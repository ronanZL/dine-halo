import { beforeEach, afterEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import type { Command, State, Result, ErrorCode } from '@dinehalo/contracts'
import { createServer } from '../src/server.ts'

let app: Awaited<ReturnType<typeof createServer>>
let file: string
const dir = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
beforeEach(async () => {
  mkdirSync(dir, { recursive: true })
  file = mkdtempSync(dir + 'api-') + '/test.sqlite'
  app = await createServer({ dbPath: file })
})
afterEach(async () => {
  await app.close()
})
const base = () => ({ commandId: randomUUID(), terminal: 'POS-01' })
const post = async (payload: Command) =>
  (await app.inject({ method: 'POST', url: '/api/commands', payload })).json<Result>()
const state = async () => (await app.inject('/api/state')).json<State>()
it('rolls back all DDL if migration version registration fails and retries on startup', async () => {
  const dbPath = file + '.fault.sqlite'
  const probe = new Database(dbPath)
  probe.exec(`CREATE TABLE kysely_migration(name TEXT PRIMARY KEY, timestamp TEXT NOT NULL);
 CREATE TRIGGER fault BEFORE INSERT ON kysely_migration BEGIN SELECT RAISE(ABORT,'version fault'); END`)
  probe.close()
  await expect(createServer({ dbPath })).rejects.toThrow()
  const check = new Database(dbPath)
  try {
    expect(
      check
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'kysely_%'")
        .all(),
    ).toEqual([])
    check.exec('DROP TRIGGER fault')
  } finally {
    check.close()
  }
  const recovered = await createServer({ dbPath })
  try {
    expect((await recovered.inject('/api/state')).json<State>().orders).toEqual([])
  } finally {
    await recovered.close()
  }
})
async function ok(c: Command) {
  const r = await post(c)
  if (!r.ok) throw Error(r.error.code)
  return r.result
}
async function fail(c: Command, code: ErrorCode) {
  expect(await post(c)).toMatchObject({ ok: false, error: { code, requestId: expect.any(String) } })
}
const open = () => ({ ...base(), kind: 'openDay' }) as const
const seat = (dayId: string) => ({ ...base(), kind: 'seat', dayId, tableId: 'A03' }) as const
async function start() {
  const dayId = (await ok(open())).entityId
  const orderId = (await ok(seat(dayId))).entityId
  return { dayId, orderId, version: 1 }
}
type Ref = Awaited<ReturnType<typeof start>>
const add = (ref: Ref, choices = ['egg', 'white']) => ({
  ...base(),
  ...ref,
  kind: 'add' as const,
  code: 'C12',
  revision: 1,
  choices,
})
const send = (ref: Ref) => ({ ...base(), ...ref, kind: 'send' as const })
const close = (dayId: string) => ({ ...base(), dayId, kind: 'closeDay' as const })
function sql(script: string) {
  const connection = new Database(file)
  try {
    connection.exec(script)
  } finally {
    connection.close()
  }
}
it('initializes an empty store once and reports healthy after migration', async () => {
  expect((await app.inject('/api/health')).statusCode).toBe(200)
  const first = await state()
  expect(first.days).toEqual([])
  expect(first.orders).toEqual([])
  expect(first.menu[0]?.code).toBe('C12')
  await app.close()
  app = await createServer({ dbPath: file })
  expect(await state()).toEqual(first)
  const db = new Database(file, { readonly: true })
  expect(db.prepare('select name from kysely_migration').all()).toEqual([{ name: '001_local' }])
  db.close()
})
it('rejects extra fields and implicit conversions at HTTP ingress', async () => {
  for (const payload of [
    { ...open(), amount: 1 },
    { ...add({ dayId: 'x', orderId: 'x', version: 1 }), version: '1' },
  ]) {
    const r = await app.inject({ method: 'POST', url: '/api/commands', payload })
    expect(r.statusCode).toBe(400)
    expect(r.json()).toMatchObject({ error: { code: 'INVALID' } })
  }
})
it('keeps failed commands after rollback and replays success before checking state', async () => {
  await fail(seat('none'), 'DAY_CLOSED')
  const cmd = open()
  const result = await ok(cmd)
  expect(await ok(cmd)).toEqual(result)
  await fail({ ...cmd, terminal: 'POS-02' }, 'COMMAND_MISMATCH')
  await fail(open(), 'DAY_OPEN')
  const s = await state()
  expect(s.days).toHaveLength(1)
  expect(s.audit.filter((a) => a.outcome === 'failure')).toHaveLength(3)
})
it('serializes two terminals and enforces day, occupancy, menu and version guards', async () => {
  const ref = await start()
  await fail(seat(ref.dayId), 'OCCUPIED')
  await fail(close(ref.dayId), 'UNFINISHED')
  await fail(send(ref), 'EMPTY')
  await fail(add(ref, ['white']), 'INVALID_CHOICES')
  await fail({ ...add(ref), revision: 2 }, 'MENU_CHANGED')
  const results = await Promise.all([post(add(ref)), post({ ...add(ref), terminal: 'POS-02' })])
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  expect(results.find((r) => !r.ok)?.error.code).toBe('VERSION_CONFLICT')
  expect((await state()).orders[0]?.portions).toHaveLength(1)
})
it('rolls back the first task and all order changes when the second insert fails', async () => {
  const ref = await start()
  await ok(add(ref))
  await ok(add({ ...ref, version: 2 }, ['hot', 'fried']))
  const cmd = send({ ...ref, version: 3 })
  sql(
    "CREATE TRIGGER fault BEFORE INSERT ON tasks WHEN (SELECT COUNT(*) FROM tasks)=1 BEGIN SELECT RAISE(ABORT,'fault'); END",
  )
  await fail(cmd, 'INTERNAL')
  const s = await state()
  expect(s.tasks).toEqual([])
  expect(s.orders[0]).toMatchObject({ version: 3, status: 'draft', check: null })
  expect(s.audit.filter((a) => a.commandId === cmd.commandId)).toMatchObject([{ outcome: 'failure' }])
  sql('DROP TRIGGER fault')
  await ok(cmd)
  expect((await state()).tasks).toHaveLength(2)
})
it('persists both portions, one payment, audit, history and close snapshot after restart', async () => {
  const ref = await start()
  await ok(add(ref))
  await ok(add({ ...ref, version: 2 }, ['hot', 'fried']))
  const cmd = send({ ...ref, version: 3 })
  const receipt = await ok(cmd)
  expect(await ok(cmd)).toEqual(receipt)
  const s = await state()
  const order = s.orders[0]!
  expect(s.tasks).toHaveLength(2)
  expect(order.portions.map((p) => p.total)).toEqual([1295, 1445])
  expect(new Set(order.portions.map((p) => p.id)).size).toBe(2)
  expect(new Set(order.portions.map((p) => p.itemId)).size).toBe(1)
  await fail(send({ ...ref, version: 4 }), 'INVALID_STATE')
  const cash = {
    ...base(),
    ...ref,
    version: 4,
    kind: 'cash' as const,
    tendered: 3000,
    checkId: order.check!.id,
  }
  await fail({ ...cash, ...base(), tendered: 2739 }, 'INSUFFICIENT')
  expect((await state()).orders[0]).toMatchObject({
    status: 'sent',
    check: { status: 'open' },
    payment: null,
  })
  const paid = await ok(cash)
  expect(paid.change).toBe(260)
  await fail({ ...cash, tendered: 4000 }, 'COMMAND_MISMATCH')
  await fail({ ...cash, ...base(), version: 5 }, 'INVALID_STATE')
  await fail(add({ ...ref, version: 5 }), 'INVALID_STATE')
  await ok(close(ref.dayId))
  await fail(seat(ref.dayId), 'DAY_CLOSED')
  const end = await state()
  expect(end.days[0]?.report).toEqual({
    orders: 1,
    subtotal: 2740,
    tax: 0,
    due: 2740,
    tendered: 3000,
    change: 260,
    net: 2740,
  })
  expect(end.orders[0]?.payment?.paid).toBe(2740)
  expect(paid.paymentId).toBe(end.orders[0]?.payment?.id)
  expect(end.audit.find((a) => a.kind === 'cash' && a.outcome === 'success')?.detail).toContain(
    paid.paymentId!,
  )
  await app.close()
  sql("UPDATE menu SET offer=json_set(offer,'$.zh','changed','$.base',5000)")
  app = await createServer({ dbPath: file })
  expect(await ok(cash)).toEqual(paid)
  const saved = await state()
  expect(saved.orders).toEqual(end.orders)
  expect(saved.tasks).toEqual(end.tasks)
  expect(saved.days).toEqual(end.days)
  expect(saved.audit).toEqual(end.audit)
  expect(saved.menu[0]?.zh).toBe('changed')
  await start()
})

it('releases an empty table with a trace and excludes it from sales', async () => {
  const ref = await start()
  const cmd = { ...base(), ...ref, kind: 'cancelEmpty' as const }
  expect(await ok(cmd)).toEqual(await ok(cmd))
  await ok(close(ref.dayId))
  const view = await state()
  expect(view.orders[0]).toMatchObject({ status: 'cancelled', check: null, payment: null })
  expect(view.days[0]?.report).toMatchObject({ orders: 0, net: 0 })
  expect(view.audit.filter((a) => a.kind === 'cancelEmpty')).toHaveLength(1)
  const next = await start()
  await ok(add(next))
  await fail({ ...base(), ...next, version: 2, kind: 'cancelEmpty' }, 'INVALID_STATE')
})
it('recovers a committed draft after a process exits inside the send transaction', async () => {
  const ref = await start()
  await ok(add(ref))
  const cmd = send({ ...ref, version: 2 })
  const before = await state()
  await app.close()
  const proc = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./interrupt.ts', import.meta.url)), file, JSON.stringify(cmd)],
    { windowsHide: true, encoding: 'utf8', timeout: 10000 },
  )
  expect(proc.status, proc.stderr).toBe(86)
  app = await createServer({ dbPath: file })
  expect(await state()).toEqual(before)
  await ok(cmd)
  expect((await state()).tasks).toHaveLength(1)
})

it('rolls back cash and table release if the success receipt cannot be saved', async () => {
  const ref = await start()
  await ok(add(ref))
  await ok(send({ ...ref, version: 2 }))
  const order = (await state()).orders[0]!
  const cmd = {
    ...base(),
    ...ref,
    version: 3,
    kind: 'cash' as const,
    tendered: 1300,
    checkId: order.check!.id,
  }
  sql("CREATE TRIGGER fail_receipt BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(cmd, 'INTERNAL')
  const after = await state()
  expect(after.orders[0]).toEqual(order)
  expect(after.audit.filter((a) => a.commandId === cmd.commandId)).toMatchObject([
    { outcome: 'failure' },
  ])
  sql('DROP TRIGGER fail_receipt')
  await fail(seat(ref.dayId), 'OCCUPIED')
  await fail({ ...cmd, tendered: 2000 }, 'COMMAND_MISMATCH')
  const [a, b] = await Promise.all([ok(cmd), ok(cmd)])
  expect(a).toEqual(b)
  expect(a.change).toBe(5)
  await ok(seat(ref.dayId))
})

it('invalidates a connected peer only after writes are visible and permits a new batch', async () => {
  await app.ready()
  const ws = await app.injectWS('/api/events')
  try {
    const changed = new Promise((resolve) => ws.once('message', resolve))
    const first = await ok(open())
    await changed
    expect((await state()).days[0]?.id).toBe(first.entityId)
    await ok(close(first.entityId))
    const next = await ok(open())
    expect(next.entityId).not.toBe(first.entityId)
    await fail(seat(first.entityId), 'DAY_CLOSED')
  } finally {
    ws.terminate()
  }
})
