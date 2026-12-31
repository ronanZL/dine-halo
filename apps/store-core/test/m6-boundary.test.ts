import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import type { IdentityResult, LegacyTask, State } from '@dinehalo/contracts'
import { createServer as startCore } from '../src/server.ts'
import { previousMerchant } from '../../../tooling/testing/legacy.ts'
const createServer = previousMerchant(startCore)
import { fixture, phone } from './upgrade-fixture.ts'

let app: Awaited<ReturnType<typeof createServer>>
let path: string
const owner = { cookie: '', token: '' }
const staff = { cookie: '', token: '' }
const admin = { adminPin: '0847', reason: 'training' }
function call(client: typeof owner, route: string, payload?: object) {
  return app.inject({
    method: payload ? 'POST' : 'GET',
    url: '/api/' + route,
    headers: { 'x-store-version': '1', cookie: client.cookie, authorization: 'Bearer ' + client.token },
    ...(payload ? { payload } : {}),
  })
}
async function identity(client: typeof owner, action: string, fields: object = {}) {
  const res = await call(client, 'identity', { v: 1, action, ...fields })
  const body = res.json<IdentityResult>()
  if (!body.ok) throw Error(body.error)
  const cookie = res.cookies[0]
  if (cookie) client.cookie = cookie.name + '=' + cookie.value
  if (body.token) client.token = body.token
  return body
}
beforeEach(async () => {
  owner.cookie = owner.token = staff.cookie = staff.token = ''
  path = (await fixture(true)).source
  app = await createServer({ dbPath: path, store: true })
  await identity(owner, 'setup', { name: 'Pine', newPin: '0847', confirm: '0847' })
  await identity(owner, 'login', { pin: '0847' })
})
afterEach(async () => {
  await app?.close()
})

it.each(['kitchen', 'expo'])('A03 A04 A05 %s restricted HTTP and live revocation', async (role) => {
  await identity(owner, 'create', {
    ...admin,
    name: 'Lee',
    role,
    ...(role === 'kitchen' ? { stations: ['汤档'] } : {}),
    newPin: '0258',
    confirm: '0258',
    temporary: false,
  })
  const { pairCode } = await identity(owner, 'issuePair', { name: 'Pass' })
  await identity(staff, 'pair', { code: pairCode })
  const { session } = await identity(staff, 'login', { pin: '0258' })
  const scope = (station: string) => call(staff, 'kitchen', { action: 'scope', station })
  expect((await scope('汤档')).json()).toEqual({ ok: true, station: '汤档', role })
  expect((await scope('炒锅')).statusCode).toBe(role === 'kitchen' ? 403 : 200)
  const state = async () => (await call(owner, 'state')).json<State>()
  const before = await state()
  expect(before.serviceStaff?.map((row) => row.id)).not.toContain(session!.employeeId)
  const order = before.orders.find((row) => row.collection?.queued)!
  const ref = { dayId: order.dayId, orderId: order.id, version: order.version }
  for (const [route, body] of [
    ['state'],
    ['settings/history'],
    ['approval', {}],
    ['audit', {}],
    ['receipt', { commandId: randomUUID() }],
    ['contact', { action: 'search', phone }],
    [
      'commands',
      { ...ref, kind: 'cash', commandId: randomUUID(), checkId: order.check!.id, tendered: 2000 },
    ],
    ['commands', { ...ref, kind: 'pickup', step: 'collect', commandId: randomUUID() }],
    ['kitchen', { action: 'legacy' }],
  ] as const) {
    const res = await call(staff, route, body)
    expect(res.statusCode, route).toBe(403)
    expect(res.body).not.toContain(phone)
  }
  expect(
    (
      await call(staff, 'identity', {
        v: 1,
        action: 'revokeDevice',
        ...admin,
        deviceId: session!.deviceId,
      })
    ).statusCode,
  ).toBe(403)
  const after = await state()
  expect(after.orders).toEqual(before.orders)
  expect(after.tasks).toEqual(before.tasks)
  expect(after.audit).toEqual(before.audit)
  const sql = new Database(path, { readonly: true })
  try {
    expect(
      sql
        .prepare("SELECT count(*) FROM identity_audit WHERE actor=? AND success=0 AND action='command'")
        .pluck()
        .get(session!.employeeId),
    ).toBe(2)
  } finally {
    sql.close()
  }
  if (role === 'kitchen') {
    await identity(owner, 'update', {
      ...admin,
      name: 'Lee',
      employeeId: session!.employeeId,
      role,
      stations: ['炒锅'],
    })
    expect((await scope('汤档')).statusCode).toBe(401)
    await identity(staff, 'login', { pin: '0258' })
    expect((await scope('汤档')).statusCode).toBe(403)
    expect((await scope('炒锅')).statusCode).toBe(200)
  }
  await identity(owner, 'revokeDevice', { ...admin, deviceId: session!.deviceId })
  expect((await scope('汤档')).statusCode).toBe(401)
})

it('A01 reviews a legacy task once, rolling back a failed receipt and replaying after restart', async () => {
  const list = async () => {
    const res = await call(owner, 'kitchen', { action: 'legacy' })
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain(phone)
    return res.json<{ tasks: LegacyTask[] }>().tasks
  }
  const tasks = await list()
  const taskId = tasks[0]!.taskId
  const input = { action: 'review', commandId: randomUUID(), taskId, reason: 'verified at station' }
  const sql = new Database(path)
  try {
    sql.exec(
      "CREATE TRIGGER fail_review BEFORE INSERT ON identity_receipts BEGIN SELECT RAISE(ABORT,'receipt fault'); END",
    )
    expect((await call(owner, 'kitchen', input)).statusCode).toBeGreaterThanOrEqual(500)
    expect(await list()).toEqual(tasks)
    sql.exec('DROP TRIGGER fail_review')
    const first = await call(owner, 'kitchen', input)
    expect(first.statusCode).toBe(200)
    await app.close()
    app = await createServer({ dbPath: path, store: true })
    expect((await call(owner, 'kitchen', input)).json()).toEqual(first.json())
    expect((await call(owner, 'kitchen', { ...input, reason: 'changed' })).statusCode).toBe(409)
    expect((await call(owner, 'kitchen', { ...input, commandId: randomUUID() })).statusCode).toBe(409)
    expect((await list()).find((task) => task.taskId === taskId)?.reason).toBe(input.reason)
    expect(
      sql
        .prepare("SELECT count(*) FROM identity_audit WHERE action='kitchen:review' AND success=1")
        .pluck()
        .get(),
    ).toBe(1)
    expect(
      sql
        .prepare("SELECT count(*) FROM identity_audit WHERE action='kitchen:review' AND success=0")
        .pluck()
        .get(),
    ).toBe(3)
  } finally {
    sql.close()
  }
})
