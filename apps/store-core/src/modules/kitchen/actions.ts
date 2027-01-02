import { createHash } from 'node:crypto'
import type { EmployeeRole, KitchenRequest } from '@dinehalo/contracts'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { publishConfig } from './config.ts'
import { printAction } from './print-admin.ts'
import { changeWork } from './board.ts'
import { packItem, packOrder } from './packing.ts'
export type Operator = { id: string; device: string; role: EmployeeRole; stations: string[] }
type Mutation = Exclude<Extract<KitchenRequest, { commandId: string }>, { action: 'review' }>
function fingerprint(input: Mutation, person: Operator) {
  const canonical = JSON.stringify([person.id, person.device, input], (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  )
  return createHash('sha256').update(canonical).digest('hex')
}
export async function kitchenAction(tx: Tx, input: Mutation, person: Operator) {
  const manager = person.role === 'owner' || person.role === 'manager'
  const actor = person.id,
    device = person.device
  if (input.action === 'pack' || input.action === 'packOrder')
    requireRule(manager || person.role === 'expo', 'FORBIDDEN')
  else if (input.action !== 'work') requireRule(manager, 'FORBIDDEN')
  const key = 'kitchen:' + input.commandId
  const hash = fingerprint(input, person)
  const previous = await tx
    .selectFrom('identity_receipts')
    .selectAll()
    .where('id', '=', key)
    .executeTakeFirst()
  if (previous) {
    requireRule(previous.fingerprint === hash, 'COMMAND_MISMATCH')
    return JSON.parse(previous.result) as { ok: true }
  }
  const at = Date.now()
  const result: Record<string, unknown> = { ok: true }
  let target = 'config'
  if (input.action === 'pack') {
    target = input.workId
    await packItem(tx, input, person, at)
  }
  if (input.action === 'packOrder') {
    target = input.orderId
    await packOrder(tx, input, person, at)
  }
  if (input.action === 'work') {
    target = input.workId
    await changeWork(tx, input, person, at)
  }
  if (input.action === 'print' || input.action === 'testPrint') {
    target = await printAction(tx, input, at, actor)
    result.jobId = target
  }
  if (input.action === 'publish') {
    requireRule(manager, 'FORBIDDEN')
    await publishConfig(tx, input.config, input.version)
    result.version = input.version + 1
  }
  await tx
    .insertInto('kitchen_events')
    .values({
      actor,
      device,
      at,
      command_id: input.commandId,
      action: input.action,
      target,
      detail: JSON.stringify(input),
    })
    .execute()
  await tx
    .insertInto('identity_audit')
    .values({
      actor,
      device,
      at,
      action: 'kitchen:' + input.action,
      target,
      detail: JSON.stringify({ commandId: input.commandId }),
      success: 1,
    })
    .execute()
  await tx
    .insertInto('identity_receipts')
    .values({ id: key, fingerprint: hash, result: JSON.stringify(result) })
    .execute()
  return result
}
