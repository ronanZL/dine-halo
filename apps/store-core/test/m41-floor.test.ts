import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { demoManager } from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import {
  add,
  app,
  base,
  close,
  fail,
  ok,
  open,
  post,
  restart,
  seat,
  send,
  sql,
  state,
  useFixture,
} from './harness.ts'
import { makeM1, oldReport } from './m1-fixture.ts'

const floor = async () => (await state()).dining!
async function table(id = 'A03') {
  const row = (await floor()).sessions.find((s) => s.tableId === id)
  expect(row).toBeDefined()
  return row!
}
type Target = { sessionId: string; version: number }
const target = ({ sessionId, version }: Target) => ({ sessionId, version })
const clear = (dayId: string, ...sessions: Target[]) => ({
  ...base(),
  dayId,
  kind: 'clearTables' as const,
  targets: sessions.map(target),
})
const resume = (dayId: string, session: Target) => ({
  ...base(),
  dayId,
  kind: 'continueDining' as const,
  ...target(session),
})
const count = (dayId: string, session: Target, action: 'add' | 'leave' | 'correct', count: number) => ({
  ...base(),
  dayId,
  kind: 'guests' as const,
  ...target(session),
  action,
  count,
})
async function pay(dayId: string, orderId: string) {
  const ref = { dayId, orderId, version: 1 }
  const portion = (await ok(add(ref))).portionId!
  const receipt = await ok(send({ ...ref, version: 2 }, portion))
  const cash = {
    ...base(),
    ...ref,
    kind: 'cash' as const,
    version: 3,
    checkId: receipt.checkId!,
    tendered: 1300,
  }
  const paid = await ok(cash)
  expect(paid.change).toBe(5)
  return { cash, paid }
}
async function settle(dayId: string, tableId = 'A03') {
  const { entityId } = await ok({ ...seat(dayId), tableId, guests: 4 })
  return pay(dayId, entityId)
}

it('T02 D06 validates guests and keeps cumulative and seated counts independent of cash', async () => {
  const dayId = (await ok(open())).entityId
  for (const guests of [undefined, 0, -1, 1.5, '2']) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: { ...seat(dayId), guests },
    })
    expect(response.json()).toMatchObject({ ok: false, error: { code: 'INVALID' } })
  }
  expect((await state()).orders).toEqual([])
  const cmd = { ...seat(dayId), guests: 4 }
  const order = await ok(cmd)
  await fail({ ...cmd, guests: 3 }, 'COMMAND_MISMATCH')
  const first = await table()
  expect(first).toMatchObject({
    guests: 4,
    present: 4,
    settledAt: null,
    paid: 0,
    orderId: order.entityId,
  })
  const plus = count(dayId, first, 'add', 2)
  expect(await ok(plus)).toEqual(await ok(plus))
  await fail({ ...plus, ...base() }, 'VERSION_CONFLICT')
  await pay(dayId, order.entityId)
  expect(await table()).toMatchObject({ guests: 6, present: 6 })
  await ok(count(dayId, await table(), 'leave', 3))
  expect(await table()).toMatchObject({ guests: 6, present: 3 })
  const correction = count(dayId, await table(), 'correct', 5)
  await ok(correction)
  const corrected = await table()
  expect(corrected).toMatchObject({ guests: 5, present: 2 })
  await fail(count(dayId, corrected, 'leave', 3), 'INVALID')
  await fail(count(dayId, corrected, 'correct', 0), 'INVALID')
  await fail(count(dayId, corrected, 'correct', 2), 'INVALID')
  await fail(count(dayId, corrected, 'add', 2147483647), 'INVALID')
  expect(await table()).toEqual(corrected)
  const changes = (await state()).audit.filter((a) => a.commandId === correction.commandId)
  expect(changes).toMatchObject([
    { outcome: 'success', kind: 'guests', terminal: correction.terminal, entityId: first.sessionId },
  ])
  expect(JSON.parse(changes[0]!.detail)).toMatchObject({
    before: { guests: 6, present: 3 },
    after: { guests: 5, present: 2 },
    tableId: 'A03',
  })
})

it('T03 recovers a pre-guest seat receipt without inventing historical counts', async () => {
  const legacy = { ...base(), dayId: 'd2', tableId: 'A03', kind: 'seat' as const }
  const receipt = { entityId: 'o2', version: 1 }
  await useFixture(async (path) => {
    await makeM1(path, 'same')
    const db = new Database(path)
    try {
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(legacy, Object.keys(legacy).sort()))
        .digest('hex')
      db.prepare('INSERT INTO commands VALUES(?,?,?)').run(
        legacy.commandId,
        fingerprint,
        JSON.stringify(receipt),
      )
      db.exec(
        "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='013_floor' BEGIN SELECT RAISE(ABORT,'floor fault'); END",
      )
      await expect(initialize(path)).rejects.toThrow()
      expect(db.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('001_local')
      expect(
        db
          .prepare("SELECT name FROM sqlite_schema WHERE name IN ('dining_sessions','dining_policy')")
          .all(),
      ).toEqual([])
      db.exec('DROP TRIGGER fault')
    } finally {
      db.close()
    }
  })
  const replay = await app.inject({ method: 'POST', url: '/api/commands', payload: legacy })
  expect(replay.json()).toEqual({ ok: true, result: receipt })
  await fail({ ...legacy, guests: 3 }, 'COMMAND_MISMATCH')
  const old = await table()
  expect(old).toMatchObject({ guests: null, present: null })
  await fail(count('d2', old, 'add', 1), 'INVALID')
  await fail(count('d2', old, 'leave', 1), 'INVALID')
  await ok(count('d2', old, 'correct', 3))
  await restart()
  expect(await table()).toMatchObject({ guests: 3, present: 3 })
  expect((await state()).days.find((d) => d.id === 'd1')?.report).toEqual(oldReport)
})

it('D01 D03 D09 manual settlement survives restart, new order retains the session and old cash', async () => {
  const dayId = (await ok(open())).entityId
  expect((await floor()).mode).toBe('manual')
  const { cash, paid } = await settle(dayId)
  const waiting = await table()
  expect(waiting).toMatchObject({
    settledAt: expect.any(String),
    paid: 1295,
    guests: 4,
    present: 4,
    lastPayment: { id: paid.paymentId },
  })
  await restart()
  expect(await ok(cash)).toEqual(paid)
  expect(await table()).toEqual(waiting)
  await fail(seat(dayId), 'OCCUPIED')
  await fail(close(dayId), 'UNFINISHED')
  const again = resume(dayId, waiting)
  const second = await ok(again)
  expect(second.entityId).not.toBe(cash.orderId)
  expect(await ok(again)).toEqual(second)
  expect(await table()).toMatchObject({
    sessionId: waiting.sessionId,
    orderId: second.entityId,
    settledAt: null,
    guests: 4,
    paid: 1295,
  })
  await fail(clear(dayId, waiting), 'VERSION_CONFLICT')
  await pay(dayId, second.entityId)
  const next = await table()
  expect(next).toMatchObject({ paid: 2590, guests: 4, present: 4, settledAt: expect.any(String) })
  expect((await state()).orders.find((o) => o.id === cash.orderId)?.payment?.id).toBe(paid.paymentId)
  const release = clear(dayId, next)
  const result = await ok(release)
  await fail(resume(dayId, next), 'VERSION_CONFLICT')
  await ok(close(dayId))
  await restart()
  expect(await ok(release)).toEqual(result)
  expect((await state()).days[0]?.report).toMatchObject({ orders: 2, net: 2590, change: 10 })
})

it('D02 automatic mode changes require a fresh version and release once with the payment', async () => {
  const command = {
    ...base(),
    kind: 'clearMode' as const,
    version: (await floor()).version,
    mode: 'auto' as const,
  }
  const receipt = await ok(command)
  await fail({ ...command, ...base(), mode: 'manual' }, 'VERSION_CONFLICT')
  await restart()
  expect(await ok(command)).toEqual(receipt)
  expect((await floor()).mode).toBe('auto')
  const dayId = (await ok(open())).entityId
  const { cash, paid } = await settle(dayId)
  expect((await floor()).sessions).toEqual([])
  const event = (await state()).audit.find((a) => a.commandId === cash.commandId)!
  expect(JSON.parse(event.detail)).toMatchObject({
    tableId: 'A03',
    sessionId: expect.any(String),
    transition: 'sent -> paid, occupied -> free',
  })
  await ok(seat(dayId))
  const next = await table()
  expect(await ok(cash)).toEqual(paid)
  expect(await table()).toEqual(next)
})

it('D01 D14 active tables cannot be cleared and failed settlement never marks them ready', async () => {
  const dayId = (await ok(open())).entityId
  const orderId = (await ok(seat(dayId))).entityId
  const ref = { dayId, orderId, version: 1 }
  const portionId = (await ok(add(ref))).portionId!
  const bill = await ok(send({ ...ref, version: 2 }, portionId))
  const before = await table()
  await fail(clear(dayId, before), 'INVALID_STATE')
  await fail(resume(dayId, before), 'INVALID_STATE')
  const cash = {
    ...base(),
    ...ref,
    version: 3,
    kind: 'cash' as const,
    checkId: bill.checkId!,
    tendered: 1300,
  }
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(cash, 'INTERNAL')
  await restart()
  expect(await table()).toEqual(before)
  expect((await state()).orders[0]).toMatchObject({
    status: 'sent',
    payment: null,
    check: { status: 'open', due: 1295 },
  })
  sql('DROP TRIGGER fault')
  await ok(cash)
  expect(await table()).toMatchObject({ settledAt: expect.any(String), paid: 1295 })
})

it('D03 cancelling an empty or unsent continuation never bypasses manual clearing', async () => {
  const dayId = (await ok(open())).entityId
  await settle(dayId)
  for (const empty of [true, false]) {
    const orderId = (await ok(resume(dayId, await table()))).entityId
    const ref = { dayId, orderId, version: 1 }
    if (empty) await ok({ ...base(), ...ref, kind: 'cancelEmpty' })
    else {
      const portionId = (await ok(add(ref))).portionId!
      await ok({ ...base(), ...ref, version: 2, kind: 'cancelPortion', portionId })
      await ok({ ...base(), ...ref, version: 3, kind: 'cancelDraft' })
    }
    expect(await table()).toMatchObject({ paid: 1295, settledAt: expect.any(String) })
    await fail(seat(dayId), 'OCCUPIED')
    await fail(close(dayId), 'UNFINISHED')
  }
  await ok(clear(dayId, await table()))
  await ok(close(dayId))
  expect((await state()).days[0]?.report).toMatchObject({ orders: 1, net: 1295 })
})

it('D03 voiding a sent continuation leaves the original paid order waiting for deliberate clearing', async () => {
  const dayId = (await ok(open())).entityId
  const { paid } = await settle(dayId)
  const waiting = await table()
  const orderId = (await ok(resume(dayId, waiting))).entityId
  const ref = { dayId, orderId, version: 1 }
  const portionId = (await ok(add(ref))).portionId!
  await ok(send({ ...ref, version: 2 }, portionId))
  const auth = { approvedBy: demoManager, reason: 'test' } as const
  await ok({ ...base(), ...ref, ...auth, version: 3, kind: 'cancelPortion', portionId })
  await ok({ ...base(), ...ref, ...auth, version: 4, kind: 'cancelSent' })
  expect(await table()).toMatchObject({
    sessionId: waiting.sessionId,
    paid: 1295,
    settledAt: expect.any(String),
    lastPayment: { id: paid.paymentId },
    orderId: null,
  })
  await fail(clear(dayId, waiting), 'VERSION_CONFLICT')
  await fail(close(dayId), 'UNFINISHED')
  await ok(clear(dayId, await table()))
  await ok(close(dayId))
  expect((await state()).days[0]?.report).toMatchObject({ orders: 1, net: 1295 })
})

it('F08 rejects quick-order sessions, wrong days and malformed nested targets', async () => {
  const dayId = (await ok(open())).entityId
  await settle(dayId)
  const id = (
    await ok({ ...base(), kind: 'quick', mode: 'eatIn', dayId, code: 'T01', choices: [], revision: 1 })
  ).entityId
  const sessionId = (await state()).orders.find((o) => o.id === id)!.sessionId
  const quick = { sessionId, version: 1 }
  const row = await table()
  await fail(clear(dayId, row, quick), 'VERSION_CONFLICT')
  await fail(count(dayId, quick, 'correct', 3), 'VERSION_CONFLICT')
  await fail(resume(dayId, quick), 'VERSION_CONFLICT')
  await fail(clear('other', row), 'DAY_CLOSED')
  for (const targets of [
    [],
    [{ ...target(row), extra: true }],
    [{ sessionId: row.sessionId, version: '2' }],
  ]) {
    const result = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: { ...clear(dayId, row), targets },
    })
    expect(result.statusCode).toBe(400)
    expect(result.json()).toMatchObject({ error: { code: 'INVALID' } })
  }
  expect((await floor()).sessions).toEqual([row])
})

it('F07 competing operators may resume or clear once, never affect the next session', async () => {
  const dayId = (await ok(open())).entityId
  await settle(dayId)
  const old = await table()
  const release = clear(dayId, old)
  const more = { ...resume(dayId, old), terminal: 'POS-02' }
  const both = await Promise.all([post(release), post(more)])
  expect(both.filter((v) => v.ok)).toHaveLength(1)
  expect(both.find((v) => !v.ok)?.error.code).toBe('VERSION_CONFLICT')
  if (both[1]?.ok) {
    await pay(dayId, both[1].result.entityId)
    await ok(clear(dayId, await table()))
  }
  await ok(seat(dayId))
  const fresh = await table()
  await fail(clear(dayId, old), 'VERSION_CONFLICT')
  await fail(resume(dayId, old), 'VERSION_CONFLICT')
  expect(await table()).toEqual(fresh)
})

it('F08 D14 rejects stale batches and rolls back the first clear on second-table failure', async () => {
  const dayId = (await ok(open())).entityId
  await settle(dayId)
  await settle(dayId, 'A04')
  const stale = clear(dayId, await table(), await table('A04'))
  const orderId = (await ok(resume(dayId, await table('A04')))).entityId
  await fail(stale, 'VERSION_CONFLICT')
  expect((await floor()).sessions).toHaveLength(2)
  await pay(dayId, orderId)
  const before = await floor()
  await fail(clear(dayId, before.sessions[0]!, before.sessions[0]!), 'INVALID')
  const release = clear(dayId, ...before.sessions)
  sql(
    "CREATE TRIGGER fault BEFORE UPDATE OF released ON assignments WHEN (SELECT count(*) FROM assignments WHERE released IS NOT NULL)=1 BEGIN SELECT RAISE(ABORT,'second'); END",
  )
  await fail(release, 'INTERNAL')
  await restart()
  expect(await floor()).toEqual(before)
  sql('DROP TRIGGER fault')
  const done = await ok(release)
  expect(await ok(release)).toEqual(done)
  expect((await floor()).sessions).toHaveLength(0)
  expect(done.cleared).toEqual(
    before.sessions.map((s) => ({ sessionId: s.sessionId, tableId: s.tableId, version: s.version + 1 })),
  )
  await fail({ ...release, targets: release.targets.slice(1) }, 'COMMAND_MISMATCH')
  expect(
    (await state()).audit.filter((a) => a.commandId === release.commandId && a.outcome === 'success'),
  ).toHaveLength(1)
  await ok(close(dayId))
})
