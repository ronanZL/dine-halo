import { afterEach, beforeEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import {
  CommandSchema,
  EmployeeCommandSchema,
  ContactSchema,
  EmployeeContactSchema,
  type Command,
} from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import type { DB } from '../src/platform/schema.ts'
import { execute } from '../src/platform/commands.ts'
import { snapshot } from '../src/queries.ts'

let db: DB
const base = (actor: string) => ({ commandId: randomUUID(), terminal: 'POS-M5', actor })
async function ok(command: Command) {
  const result = await execute(db, command, randomUUID(), 'strict')
  if (!result.ok) throw Error(result.error.code)
  return result.result
}
beforeEach(async () => {
  db = await initialize(':memory:')
  await db
    .insertInto('employees')
    .values([
      { id: 's1', name: 'Lee', temporary: 0, active: 1, pin: null, role: 'server' },
      { id: 's2', name: 'Lee', temporary: 0, active: 1, pin: null, role: 'server' },
      { id: 'm', name: 'Lin', temporary: 0, active: 1, pin: null, role: 'manager' },
    ])
    .execute()
})
afterEach(async () => {
  await db.destroy()
})

it('I07 keeps demo names and trusted employee IDs in separate strict schemas', async () => {
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } })
  try {
    for (const [path, schema] of [
      ['/demo', CommandSchema],
      ['/trusted', EmployeeCommandSchema],
      ['/demo-contact', ContactSchema],
      ['/trusted-contact', EmployeeContactSchema],
    ] as const) {
      app.post(path, { schema: { body: schema } }, async () => true)
    }
    const check = async (url: string, payload: object) =>
      (await app.inject({ url, method: 'POST', payload })).statusCode
    const payload = {
      ...base('s1'),
      kind: 'handoff',
      dayId: 'day',
      server: 's2',
      policyVersion: 1,
      targets: [{ sessionId: 's', version: 1, orderVersion: 1 }],
    }
    expect(await check('/demo', payload)).toBe(400)
    expect(await check('/trusted', payload)).toBe(200)
    expect(await check('/trusted', { ...payload, actor: undefined })).toBe(400)
    expect(await check('/trusted', { ...payload, approvedBy: 'Demo Chen' })).toBe(400)
    const contact = {
      actor: 's1',
      terminal: 'POS-M5',
      action: 'view',
      orderId: 'o',
      version: 1,
      approvedBy: 'm',
    }
    expect(await check('/demo-contact', contact)).toBe(400)
    expect(await check('/trusted-contact', contact)).toBe(200)
    expect(await check('/trusted-contact', { ...contact, approvedBy: 'Demo Chen' })).toBe(400)
  } finally {
    await app.close()
  }
})

it('A07 refuses assistance from a disabled responsible employee', async () => {
  const dayId = (await ok({ ...base('m'), kind: 'openDay' })).entityId
  const { entityId: orderId } = await ok({
    ...base('s1'),
    kind: 'seat',
    dayId,
    tableId: 'A03',
    guests: 2,
  })
  await db.updateTable('service_policy').set({ assistance: 'approval' }).execute()
  await db.updateTable('employees').set({ active: 0 }).where('id', '=', 's1').execute()
  const request = (assistedBy: string) => ({
    ...base('s2'),
    assistedBy,
    kind: 'add' as const,
    dayId,
    orderId,
    version: 1,
    code: 'C12',
    revision: 1,
    choices: ['egg', 'white'],
  })
  await expect(execute(db, request('s1'), randomUUID(), 'strict')).resolves.toMatchObject({
    ok: false,
    error: { code: 'APPROVAL_REQUIRED' },
  })
  await ok(request('m'))
})
it('I07 owner disabled mid-service: only management can hand off to an active employee, preserving credit', async () => {
  const dayId = (await ok({ ...base('m'), kind: 'openDay' })).entityId
  const { sessionId, entityId: orderId } = await ok({
    ...base('s1'),
    kind: 'seat',
    dayId,
    tableId: 'A03',
    guests: 2,
  })
  await ok({
    ...base('s1'),
    kind: 'add',
    dayId,
    orderId,
    version: 1,
    code: 'C12',
    revision: 1,
    choices: ['egg', 'white'],
  })
  await db.updateTable('employees').set({ active: 0 }).where('id', '=', 's1').execute()
  const view = await db.transaction().execute((tx) => snapshot(tx, 'strict', true))
  expect(view.serviceStaff).toContainEqual({ id: 's1', name: 'Lee', active: false })
  const command = {
    kind: 'handoff',
    dayId,
    server: 's2',
    policyVersion: 1,
    targets: [{ sessionId: sessionId!, version: 1, orderVersion: 2 }],
  } as const
  const request = (actor: string, server = 's2') => ({
    ...base(actor),
    ...command,
    server,
    targets: [...command.targets],
  })
  for (const c of [
    request('s2'),
    request('m', 's1'),
    request('m', 'unknown'),
    request('m', 'Demo Chen'),
  ]) {
    await expect(execute(db, c, randomUUID(), 'strict')).resolves.toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    })
  }
  await ok(request('m'))
  expect(await db.selectFrom('service_origins').select('server').executeTakeFirst()).toEqual({
    server: 's1',
  })
  expect(await db.selectFrom('dining_sessions').select('server').executeTakeFirst()).toEqual({
    server: 's2',
  })
  expect(await db.selectFrom('portion_service').select('entered_by').executeTakeFirst()).toEqual({
    entered_by: 's1',
  })
  expect(
    await db
      .selectFrom('audit')
      .select('actor')
      .where('kind', '=', 'handoff')
      .where('outcome', '=', 'success')
      .execute(),
  ).toEqual([{ actor: 'm' }])
})
it('A07 rejects fake and inactive approvers, honors active manager grants', async () => {
  const dayId = (await ok({ ...base('m'), kind: 'openDay' })).entityId
  const { sessionId } = await ok({ ...base('s1'), kind: 'seat', dayId, tableId: 'A03', guests: 2 })
  await db.updateTable('service_policy').set({ handoff: 'manager' }).execute()
  const request = (approvedBy: string) => ({
    ...base('s1'),
    approvedBy,
    kind: 'handoff' as const,
    dayId,
    server: 's2',
    policyVersion: 1,
    targets: [{ sessionId: sessionId!, version: 1, orderVersion: 1 }],
  })
  for (const id of ['Demo Chen', 's2', 'missing'])
    await expect(execute(db, request(id), randomUUID(), 'strict')).resolves.toMatchObject({
      ok: false,
      error: { code: 'APPROVAL_REQUIRED' },
    })
  await db.updateTable('employees').set({ active: 0 }).where('id', '=', 'm').execute()
  await expect(execute(db, request('m'), randomUUID(), 'strict')).resolves.toMatchObject({
    ok: false,
    error: { code: 'APPROVAL_REQUIRED' },
  })
  await db.updateTable('employees').set({ active: 1 }).where('id', '=', 'm').execute()
  await ok(request('m'))
})
