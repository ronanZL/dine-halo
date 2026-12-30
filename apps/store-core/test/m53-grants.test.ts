import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { IdentityInput } from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import type { DB } from '../src/platform/schema.ts'
import { initializeIdentity, prepareSessionLookup } from '../src/modules/sessions/index.ts'
import { createApprovals } from '../src/modules/approval/index.ts'

let db: DB
const input = {
  kind: 'cancelPortion',
  commandId: 'cmd-7',
  orderId: 'o1',
  dayId: 'day',
  version: 2,
  portionId: 'p',
  reason: 'mistake',
  restock: { unprepared: true, reason: 'not cooked' },
}
const scopes = ['manager', 'restock']
const request = { action: 'begin', route: 'command', input, scopes }
const pin = '0743'
async function setup() {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const path = mkdtempSync(root + 'approval-') + '/db.sqlite'
  db = await initialize(path, true)
  const identity = await initializeIdentity(db, path)
  let token = '',
    device = ''
  async function act(input: IdentityInput) {
    const { result, secret } = await identity({
      kind: 'identity',
      input,
      device,
      token,
      commandId: randomUUID(),
    })
    if (!result.ok) throw Error(result.error)
    device = secret ?? device
    token = result.token ?? token
    return result
  }
  await act({ action: 'setup', v: 1, name: 'Owner', newPin: pin, confirm: pin })
  await act({ action: 'login', v: 1, pin })
  for (const [newPin, temporary] of [
    ['0752', false],
    ['3962', true],
  ] as const)
    await act({
      action: 'create',
      v: 1,
      name: 'Lee',
      adminPin: pin,
      reason: 'training',
      role: temporary ? 'manager' : 'server',
      newPin,
      confirm: newPin,
      temporary,
    })
  await act({ action: 'login', v: 1, pin: '0752' })
  const lookup = await prepareSessionLookup(db, path)
  const current = (await db.transaction().execute((tx) => lookup(tx, device, token, Date.now())))!
  const approvals = await createApprovals(db, path)
  const call = (data: unknown) => approvals.handle(current, token, data)
  const begin = async (data: unknown = request) => {
    const res = await call(data)
    expect(res.status).toBe(200)
    return (res.body as { id: string }).id
  }
  const verify = (id: string, value = pin) => call({ action: 'verify', id, pin: value })
  const resolve = (id: string) => approvals.resolve(current, token, id, 'command', input)
  return { approvals, act, current, token, call, begin, verify, resolve }
}
let fixture: Awaited<ReturnType<typeof setup>>
beforeEach(async () => {
  fixture = await setup()
})
afterEach(async () => {
  vi.useRealTimers()
  await db?.destroy()
})

it('A04 A10 binds two scopes to one verified command and audits only committed scopes', async () => {
  const { approvals, current, token, begin, verify, resolve } = fixture
  const id = await begin()
  expect(resolve(id)).toBeUndefined()
  expect((await verify(id)).status).toBe(200)
  const grant = resolve(id)!
  expect(grant.scopes).toEqual(scopes)
  expect(approvals.resolve(current, token + 'x', id, 'command', input)).toBeUndefined()
  expect(resolve(id)).toBe(grant)
  const audit = () =>
    db
      .selectFrom('identity_audit')
      .selectAll()
      .where('action', 'like', 'approval%')
      .where('success', '=', 1)
      .execute()
  await expect(
    db.transaction().execute(async (tx) => {
      await approvals.consume(tx, grant)
      throw Error('rollback')
    }),
  ).rejects.toThrow('rollback')
  expect(await audit()).toEqual([])
  await db.transaction().execute((tx) => approvals.consume(tx, grant))
  expect(await audit()).toHaveLength(2)
  await expect(db.transaction().execute((tx) => approvals.consume(tx, grant))).rejects.toThrow()
  approvals.finish(id)
  expect(resolve(id)).toBeUndefined()
})
it('A05 wrong device cannot revoke a grant, but changing a verified request does', async () => {
  const { approvals, current, token, begin, verify, resolve } = fixture
  const other = { ...current, device: { ...current.device, id: 'other' } }
  const id = await begin()
  await verify(id)
  expect(approvals.resolve(other, token, id, 'contact', input)).toBeUndefined()
  expect(resolve(id)).toBeDefined()
  expect(
    approvals.resolve(current, token, id, 'command', {
      ...input,
      restock: { ...input.restock, reason: 'other' },
    }),
  ).toBeUndefined()
  expect(resolve(id)).toBeUndefined()
  const next = await begin()
  await verify(next)
  expect(approvals.resolve(current, token, next, 'contact', input)).toBeUndefined()
  expect(resolve(next)).toBeUndefined()
})
it('A05 A10 120s request, 15s confirmation and cancellation revoke attempts', async () => {
  const { begin, verify, resolve, call } = fixture
  vi.useFakeTimers({ toFake: ['Date'] })
  const t = Date.now()
  const late = await begin()
  vi.setSystemTime(t + 120000)
  expect((await verify(late)).status).not.toBe(200)
  const id = await begin()
  vi.setSystemTime(t + 239999)
  expect((await verify(id)).status).toBe(200)
  vi.setSystemTime(t + 254998)
  expect(resolve(id)).toBeDefined()
  vi.setSystemTime(t + 254999)
  expect(resolve(id)).toBeUndefined()
  const canceled = await begin()
  expect((await call({ action: 'cancel', id: canceled })).status).toBe(200)
  expect((await verify(canceled)).status).not.toBe(200)
})
it('A05 refuses forged approval, temporary or non-manager PINs and enforces device limits', async () => {
  const { begin, verify, call } = fixture
  expect((await call({ ...request, input: { ...input, approvedBy: 'Demo Chen' } })).status).not.toBe(200)
  const id = await begin()
  for (const attempt of ['3962', '0752', '9999', '9999'])
    expect((await verify(id, attempt)).status).not.toBe(200)
  expect((await verify(id, '9999')).status).toBe(429)
  expect((await verify(id)).status).toBe(429)
  expect(
    await db.selectFrom('identity_audit').select('seq').where('success', '=', 0).execute(),
  ).toHaveLength(7)
})
it('A07 receiver verification requires the designated employee', async () => {
  const { begin, verify, current } = fixture
  const id = await begin({
    ...request,
    scopes: ['receiver'],
    input: {
      kind: 'handoff',
      dayId: 'day',
      commandId: 'handoff',
      server: current.actor.id,
      policyVersion: 1,
      targets: [{ sessionId: 'd1', version: 1, orderVersion: 1 }],
    },
  })
  expect((await verify(id)).status).not.toBe(200)
  expect((await verify(id, '0752')).status).toBe(200)
})
it('A10 current approver role is checked at commit', async () => {
  const { approvals, begin, verify, resolve } = fixture
  const id = await begin()
  expect((await verify(id)).status).toBe(200)
  const grant = resolve(id)!
  await db.updateTable('employees').set({ role: 'cashier' }).where('id', '=', grant.approver).execute()
  await expect(db.transaction().execute((tx) => approvals.consume(tx, grant))).rejects.toThrow()
})
