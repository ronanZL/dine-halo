import { it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { join } from 'node:path'
import { initialize } from '../src/platform/database.ts'
import { testDirectory, ok } from './upgrade-fixture.ts'
import { createSync } from '../src/modules/m9/index.ts'
import { snapshot } from '../src/queries.ts'

it('upgrades a bound 026 store without inheriting legacy web opt-in', async () => {
  const path = join(testDirectory(), 'legacy.sqlite')
  let db = await initialize(path)
  try {
    await sql`DROP INDEX m9_decision`.execute(db)
    await sql`ALTER TABLE m9_store DROP COLUMN enabled`.execute(db)
    await sql`ALTER TABLE m9_inbox DROP COLUMN sent`.execute(db)
    await sql`DELETE FROM kysely_migration WHERE name='027_online'`.execute(db)
    await sql`INSERT INTO m10_settings VALUES('web','open')`.execute(db)
    await sql`UPDATE m9_store SET bound='demo',ack=41,active=3`.execute(db)
    await db.destroy()
    db = await initialize(path)
    expect((await sql`SELECT * FROM m9_store`.execute(db)).rows[0]).toMatchObject({
      bound: 'demo',
      ack: 41,
      active: 3,
      enabled: 0,
    })
  } finally {
    await db.destroy()
  }
})

it('defaults to paused, persists and audits manager decisions, coalesces uploads and recovers independently of the POS', async () => {
  const path = join(testDirectory(), 'auto.sqlite')
  let db = await initialize(path)
  vi.stubEnv('DINEHALO_CLOUD_STORE', 'test')
    .stubEnv('DINEHALO_CLOUD_URL', 'http://127.0.0.1:1234')
    .stubEnv('DINEHALO_CLOUD_TOKEN', 'fake')
  let offline = false
  const calls: string[] = []
  const held = Promise.withResolvers<void>()
  const fetcher = vi.fn(async (url: string, options: RequestInit) => {
    const name = url.split('/').at(-1)!
    calls.push(name)
    if (offline) throw Error('network')
    const input = JSON.parse(String(options.body))
    if (name === 'sync' && input.events.length) await held.promise
    return Response.json({
      ok: true,
      version: 3,
      orders: [],
      through: input.events?.at(-1)?.seq ?? 0,
      open: !input.paused,
    })
  })
  vi.stubGlobal('fetch', fetcher)
  const ctx = { actor: 'boss', terminal: 'POS-a', role: 'owner', requestId: randomUUID() } as const
  let sync = createSync(db)
  const run = async (action: string, extra = {}) => (await sync.request({ action, ...extra }, ctx)).body
  try {
    expect(await run('connect')).toMatchObject({ enabled: false, paused: true })
    const id = randomUUID()
    const toggle = { commandId: id, enabled: true }
    expect(
      (await sync.request({ action: 'toggle', ...toggle }, { ...ctx, role: 'cashier' })).status,
    ).toBe(403)
    expect(await run('toggle', toggle)).toMatchObject({ enabled: true, paused: true })
    expect(await run('toggle', toggle)).toMatchObject({ enabled: true })
    expect(await run('toggle', { ...toggle, enabled: false })).toMatchObject({
      error: 'COMMAND_MISMATCH',
    })
    expect((await sql`SELECT * FROM m9_audit WHERE action='toggle'`.execute(db)).rows).toHaveLength(1)
    sync.stop()
    await db.destroy()
    db = await initialize(path)
    sync = createSync(db)
    expect(await run('status')).toMatchObject({ enabled: true, paused: true })
    offline = true
    await ok(db, { kind: 'openDay', terminal: 'POS-01', commandId: randomUUID() })
    await sync.tick()
    expect(await run('status')).toMatchObject({ issue: 'OFFLINE', pending: 1 })
    offline = false
    calls.length = 0
    const background = sync.tick()
    await vi.waitFor(() => expect(calls).toContain('sync'))
    const manual = run('connect')
    await ok(db, {
      kind: 'changeLimit',
      terminal: 'POS-01',
      previous: 5000,
      amount: 4900,
      commandId: randomUUID(),
    })
    held.resolve()
    await Promise.all([manual, background])
    expect(calls.filter((a) => a === 'sync')).toHaveLength(1)
    expect(await run('status')).toMatchObject({ through: 1, pending: 1 })
    await sync.tick()
    expect(await run('status')).toMatchObject({ through: 2, pending: 0 })
    calls.length = 0
    await run('sync')
    await run('orders')
    await run('alerts')
    expect(calls).toEqual(['inbox'])
  } finally {
    held.resolve()
    sync.stop()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await db.destroy()
  }
})

it('schedules independent tasks with no POS requests, no idle sales posts and immediate inventory updates', async () => {
  const db = await initialize(':memory:')
  const sync = createSync(db)
  const calls: string[] = []
  try {
    await sql`UPDATE m9_store SET bound='auto'`.execute(db)
    vi.stubEnv('DINEHALO_CLOUD_STORE', 'auto')
      .stubEnv('DINEHALO_CLOUD_URL', 'http://127.0.0.1:1234')
      .stubEnv('DINEHALO_CLOUD_TOKEN', 'fake')
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url.split('/').at(-1)!)
      return Response.json({ ok: true, open: false, version: 2, orders: [] })
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    sync.start()
    await vi.advanceTimersByTimeAsync(1)
    const count = (name: string) => calls.filter((x) => x === name).length
    expect(count('heartbeat')).toBe(1)
    calls.length = 0
    await vi.advanceTimersByTimeAsync(60000)
    expect(count('heartbeat')).toBe(4)
    expect(count('inbox')).toBe(12)
    expect(count('inventory')).toBe(2)
    expect(count('hostStatus')).toBe(1)
    expect(count('sync')).toBe(0)
    await sql`UPDATE stock_pools SET remaining=0`.execute(db)
    sync.changed()
    sync.changed()
    await vi.advanceTimersByTimeAsync(151)
    expect(count('inventory')).toBe(3)
    expect(count('heartbeat')).toBe(4)
  } finally {
    sync.stop()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await db.destroy()
  }
})

it('runs a dine-in sale and closing during an outage, retries a lost acknowledgement without double counting', async () => {
  const db = await initialize(':memory:')
  const sync = createSync(db)
  const base = () => ({ terminal: 'POS-01', commandId: randomUUID() })
  const copies = new Map<number, { id: string; net: number }>()
  let offline = true,
    loseAck = true
  try {
    await sql`UPDATE m9_store SET bound='test'`.execute(db)
    await sql`UPDATE m8_policy SET legacy=1`.execute(db)
    vi.stubEnv('DINEHALO_CLOUD_STORE', 'test')
      .stubEnv('DINEHALO_CLOUD_URL', 'http://127.0.0.1:1234')
      .stubEnv('DINEHALO_CLOUD_TOKEN', 'fake')
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      if (offline) throw new TypeError('offline')
      if (url.endsWith('/sync')) {
        for (const row of JSON.parse(String(options.body)).events) {
          if (copies.has(row.seq)) expect(copies.get(row.seq)).toEqual(row)
          copies.set(row.seq, row)
        }
        if (loseAck) {
          loseAck = false
          throw new TypeError('lost ack')
        }
      }
      return Response.json({ ok: true, through: copies.size, version: 0, orders: [], open: false })
    })
    const state = await db.transaction().execute((tx) => snapshot(tx, 'relaxed'))
    await ok(db, { ...base(), kind: 'clearMode', mode: 'auto', version: state.dining!.version })
    const dayId = (await ok(db, { ...base(), kind: 'openDay' })).entityId
    await sync.tick()
    const orderId = (await ok(db, { ...base(), kind: 'seat', dayId, tableId: 'A03', guests: 2 }))
      .entityId
    const ref = { dayId, orderId }
    const portion = await ok(db, {
      ...base(),
      ...ref,
      kind: 'add',
      code: 'C12',
      choices: ['egg', 'white'],
      revision: 1,
      version: 1,
    })
    const sent = await ok(db, {
      ...base(),
      ...ref,
      kind: 'send',
      portionIds: [portion.portionId!],
      version: 2,
    })
    await sync.tick()
    expect((await db.selectFrom('tasks').selectAll().execute()).length).toBeGreaterThan(0)
    const paid = await ok(db, {
      ...base(),
      ...ref,
      kind: 'cash',
      version: 3,
      checkId: sent.checkId!,
      tendered: 1300,
    })
    expect(paid.change).toBe(5)
    await ok(db, { ...base(), dayId, kind: 'closeDay' })
    await sync.tick()
    expect(copies.size).toBe(0)
    offline = false
    await sync.tick()
    const ack = async () =>
      (await sql<{ ack: number }>`SELECT ack FROM m9_store`.execute(db)).rows[0]!.ack
    expect(await ack()).toBe(0)
    await sync.tick()
    expect(await ack()).toBe(7)
    expect([...copies.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect([...copies.values()].reduce((sum, row) => sum + row.net, 0)).toBe(1295)
  } finally {
    sync.stop()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await db.destroy()
  }
})
