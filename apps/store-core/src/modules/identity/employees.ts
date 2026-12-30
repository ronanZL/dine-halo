import { randomUUID } from 'node:crypto'
import type { Selectable } from 'kysely'
import type { IdentityError, IdentityInput, PinLength, TemporaryPin } from '@dinehalo/contracts'
import type { Schema, Tx } from '../../platform/schema.ts'
import { pendingReceipts } from '../business-day/index.ts'
import { checkNewPin, generateTemporaryPin, pinReservedUntil } from './pin.ts'

type Employee = Selectable<Schema['employees']>
type Digest = (pin: string) => string
type Managed = { target: string; detail: string; temporaryPins?: TemporaryPin[] }

export class IdentityDenied extends Error {
  readonly code: IdentityError
  constructor(code: IdentityError) {
    super(code)
    this.code = code
  }
}

function requireAccess(condition: unknown, code: IdentityError): asserts condition {
  if (!condition) throw new IdentityDenied(code)
}

function auditDetail(fields: object) {
  return JSON.stringify(fields, (_, value: unknown) =>
    typeof value === 'string' ? value.replace(/[0-9]{4,}/g, '***') : value,
  )
}

export function stationScope({ role, stations }: Pick<Employee, 'role' | 'stations'>) {
  return role === 'kitchen' ? { stations: JSON.parse(stations) as string[] } : {}
}

function auditProfile(employee: Employee) {
  const { name, role, active, temporary } = employee
  return { name, role, active, temporary, ...stationScope(employee) }
}

async function revoke(tx: Tx, id: string) {
  await tx.deleteFrom('identity_sessions').where('employee_id', '=', id).execute()
  await tx.deleteFrom('identity_pairs').where('issuer', '=', id).execute()
}

async function usedPins(tx: Tx, now: number) {
  const credentials = await tx
    .selectFrom('employees')
    .select('pin')
    .where('pin', 'is not', null)
    .execute()
  const reserved = await tx
    .selectFrom('identity_reserved')
    .select('pin')
    .where('until_ms', '>', now)
    .execute()
  return new Set([...credentials, ...reserved].map((row) => row.pin))
}

function validatedDigest(
  input: { newPin: string; confirm: string },
  length: PinLength,
  used: Set<string | null>,
  digest: Digest,
) {
  const result = checkNewPin(input.newPin, input.confirm, length, (pin) => used.has(digest(pin)))
  requireAccess(result !== 'unavailable', 'PIN_UNAVAILABLE')
  requireAccess(result === 'ok', 'PIN_INVALID')
  return digest(input.newPin)
}

async function resize(
  tx: Tx,
  input: Extract<IdentityInput, { action: 'resize' }>,
  actor: Employee,
  length: PinLength,
  now: number,
  digest: Digest,
): Promise<Managed> {
  requireAccess(actor.role === 'owner', 'FORBIDDEN')
  requireAccess(input.length !== length, 'INVALID')
  const open = await tx.selectFrom('days').select('id').where('closed', 'is', null).executeTakeFirst()
  requireAccess(!open, 'DAY_ACTIVE')
  const paidDays = await tx
    .selectFrom('audit')
    .select('day_id')
    .distinct()
    .where('kind', 'in', ['cash', 'payBills', 'takePayment'])
    .where('outcome', '=', 'success')
    .execute()
  for (const { day_id } of paidDays) {
    if (day_id) requireAccess(!(await pendingReceipts(tx, day_id)).length, 'DAY_ACTIVE')
  }
  const used = await usedPins(tx, now)
  const ownerPin = validatedDigest(input, input.length, used, digest)
  used.add(ownerPin)
  await tx
    .updateTable('employees')
    .set({ pin: ownerPin, temporary: 0 })
    .where('id', '=', actor.id)
    .execute()
  const others = await tx
    .selectFrom('employees')
    .select(['id', 'name', 'role'])
    .where('id', '!=', actor.id)
    .where('active', '=', 1)
    .orderBy('name')
    .orderBy('id')
    .execute()
  const temporaryPins: TemporaryPin[] = []
  for (const { id, name, role } of others) {
    const pin = generateTemporaryPin(input.length, (candidate) => used.has(digest(candidate)))
    requireAccess(pin, 'PIN_UNAVAILABLE')
    const hash = digest(pin)
    used.add(hash)
    await tx.updateTable('employees').set({ pin: hash, temporary: 1 }).where('id', '=', id).execute()
    temporaryPins.push({ id, name, role, pin })
  }
  await tx.updateTable('identity_config').set({ length: input.length }).where('id', '=', 1).execute()
  await tx.deleteFrom('identity_sessions').execute()
  await tx.deleteFrom('identity_pairs').execute()
  return {
    target: actor.id,
    temporaryPins,
    detail: auditDetail({
      before: length,
      after: input.length,
      count: others.length + 1,
      reason: input.reason,
    }),
  }
}

// The caller authenticates the current PIN and owns the transaction and audit write.
export async function manageEmployee(
  tx: Tx,
  input: IdentityInput,
  actor: Employee,
  length: PinLength,
  now: number,
  digest: Digest,
): Promise<Managed> {
  requireAccess(actor.active, 'FORBIDDEN')
  if (input.action === 'changePin') {
    const pin = validatedDigest(input, length, await usedPins(tx, now), digest)
    await tx.updateTable('employees').set({ pin, temporary: 0 }).where('id', '=', actor.id).execute()
    await revoke(tx, actor.id)
    return {
      target: actor.id,
      detail: auditDetail({
        before: auditProfile(actor),
        after: auditProfile({ ...actor, temporary: 0 }),
      }),
    }
  }
  const owner = actor.role === 'owner'
  requireAccess(!actor.temporary && (owner || actor.role === 'manager'), 'FORBIDDEN')
  if (input.action === 'resize') return resize(tx, input, actor, length, now, digest)
  if ('role' in input) requireAccess(owner || input.role !== 'manager', 'FORBIDDEN')
  if (input.action === 'create') {
    const pin = validatedDigest(input, length, await usedPins(tx, now), digest)
    const employee = {
      id: randomUUID(),
      name: input.name.trim(),
      role: input.role,
      stations: JSON.stringify(input.role === 'kitchen' ? input.stations : []),
      active: 1,
      temporary: Number(input.temporary),
      pin,
    }
    await tx.insertInto('employees').values(employee).execute()
    return {
      target: employee.id,
      detail: auditDetail({ before: null, after: auditProfile(employee), reason: input.reason }),
    }
  }
  requireAccess('employeeId' in input, 'INVALID')
  const old = await tx
    .selectFrom('employees')
    .selectAll()
    .where('id', '=', input.employeeId)
    .executeTakeFirst()
  requireAccess(old && old.role !== 'owner' && (owner || old.role !== 'manager'), 'FORBIDDEN')
  requireAccess(old.active || input.action === 'reset', 'CONFLICT')
  let next = old
  switch (input.action) {
    case 'update':
      next = {
        ...old,
        name: input.name.trim(),
        role: input.role,
        stations: JSON.stringify(input.role === 'kitchen' ? input.stations : []),
      }
      break
    case 'disable':
      requireAccess(old.pin, 'CONFLICT')
      await tx
        .insertInto('identity_reserved')
        .values({ pin: old.pin, until_ms: pinReservedUntil(now) })
        .onConflict((oc) => oc.column('pin').doUpdateSet({ until_ms: pinReservedUntil(now) }))
        .execute()
      next = { ...old, pin: null, temporary: 0, active: 0 }
      break
    case 'reset':
      next = {
        ...old,
        pin: validatedDigest(input, length, await usedPins(tx, now), digest),
        temporary: Number(input.temporary),
        active: 1,
      }
      break
    case 'forceLogout':
      break
  }
  if (next !== old)
    await tx
      .updateTable('employees')
      .set({ ...auditProfile(next), stations: next.stations, pin: next.pin })
      .where('id', '=', old.id)
      .execute()
  if (input.action !== 'update' || old.role !== next.role || old.stations !== next.stations)
    await revoke(tx, old.id)
  return {
    target: old.id,
    detail: auditDetail({
      before: auditProfile(old),
      after: auditProfile(next),
      reason: input.reason,
    }),
  }
}
