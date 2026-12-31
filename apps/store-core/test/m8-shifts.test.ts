import { expect, it } from 'vitest'
import { sql } from 'kysely'
import { initialize } from '../src/platform/database.ts'
import { m8, tickM8, beforeShift, blindCount, estimate } from '../src/modules/m8/index.ts'
import { openDay } from '../src/modules/business-day/index.ts'

const manager = {
  approve: async () => 'manager',
  actor: 'manager',
  role: 'manager',
  terminal: 'POS-01',
  requestId: 'test',
} as const
const staff = { ...manager, actor: 'counter', role: 'cashier' } as const
const id = () => crypto.randomUUID()

it('M8-01–04 rollback, replay, stale versions, blind count and double signature', async () => {
  const db = await initialize(':memory:')
  try {
    const day = (await db.transaction().execute((tx) => openDay(tx, new Date().toISOString()))).entityId
    const cmd = (action: string, revision: number, details: object = {}) => ({
      action,
      revision,
      day,
      id: id(),
      ...details,
    })
    const open = cmd('open', 0, {
      account: 'A',
      mode: 'station',
      amount: 10000,
      blind: true,
      owner: 'counter',
    })
    const first = await m8(db, open, manager)
    expect(first.status).toBe(200)
    expect((await m8(db, { ...open, id: id() }, manager)).status).toBe(409)
    expect(await m8(db, open, manager)).toEqual(first)
    expect((await m8(db, { ...open, amount: 7 }, manager)).status).toBe(409)
    const other = { ...manager, terminal: 'POS-02' }
    expect(
      (
        await m8(
          db,
          cmd('open', 1, { account: 'B', mode: 'station', amount: 0, owner: 'manager' }),
          other,
        )
      ).status,
    ).toBe(200)
    const transfer = cmd('transfer', 2, { account: 'A', target: 'B', amount: 1000, reason: 'deposit' })
    await sql
      .raw(
        "CREATE TRIGGER fail_transfer BEFORE INSERT ON m8_entries WHEN NEW.account='B' BEGIN SELECT RAISE(ABORT,'stop'); END",
      )
      .execute(db)
    expect((await m8(db, transfer, manager)).status).toBe(500)
    await sql.raw('DROP TRIGGER fail_transfer').execute(db)
    expect((await m8(db, transfer, manager)).status).toBe(200)
    expect((await m8(db, transfer, manager)).status).toBe(200)
    expect((await sql`select * from m8_entries where ref=${transfer.id}`.execute(db)).rows).toHaveLength(
      2,
    )
    const act = async (
      action: string,
      revision: number,
      fields: object = {},
      who: typeof manager | typeof staff = manager,
    ) => (await m8(db, cmd(action, revision, { account: 'A', ...fields }), who)).status
    expect(await act('counting', 3, {}, staff)).toBe(200)
    expect(await blindCount(db, 'counter')).toBe(true)
    const hidden = JSON.stringify((await m8(db, { action: 'view' }, staff)).body)
    expect(hidden).not.toContain('9000')
    expect(hidden).not.toContain('10000')
    expect(await act('count', 4, { amount: 8960 }, staff)).toBe(200)
    const review = { reason: 'short', owner: 'counter', deadline: '2030-01-01' }
    expect(await act('review', 5, review)).toBe(409)
    expect(await act('count', 5, { amount: 8960 }, staff)).toBe(200)
    expect(await act('review', 6, review)).toBe(200)
    expect(await act('sign', 7, {}, staff)).toBe(200)
    expect(await act('accept', 8, {}, staff)).toBe(409)
    expect(await act('accept', 8)).toBe(200)
    expect(await act('accept', 9)).toBe(409)
    await expect(
      db
        .transaction()
        .execute((tx) =>
          beforeShift(
            tx,
            { kind: 'closeDay', dayId: day, terminal: 'POS-01', commandId: id() },
            new Date().toISOString(),
          ),
        ),
    ).rejects.toThrow()
  } finally {
    await db.destroy()
  }
})

it('M8-08 uses frozen net sales and keeps missing estimates distinct from zero', () => {
  const rates = { items: { C12: 250 }, groups: { lunch: 3000 }, fallback: 3500 }
  expect(estimate(1000, 'C12', 'lunch', rates)).toEqual({ cost: 250, source: 'item' })
  expect(estimate(1000, 'D12', 'lunch', rates).cost).toBe(300)
  expect(estimate(1000, 'D12', 'other', rates).cost).toBe(350)
  expect(estimate(1000, 'D12', 'other', { items: {}, groups: {} }).cost).toBeNull()
})

it('M8-02,05–07 posts the cash net once and offsets one tip with traceable transfer and frozen Z', async () => {
  const db = await initialize(':memory:')
  try {
    const at = new Date().toISOString()
    const day = (await db.transaction().execute((tx) => openDay(tx, at))).entityId
    const act = (action: string, revision: number, fields: object = {}) =>
      m8(db, { action, revision, day, id: id(), account: 'A', reason: 'vouchers', ...fields }, manager)
    const state = async () =>
      (await m8(db, { action: 'view', day }, manager)).body as {
        revision: number
        balances: { expected: number }[]
        net: number
        expenses: number
        sealed: boolean
      }
    expect((await act('open', 0, { amount: 10000, owner: 'manager' })).status).toBe(200)
    expect(
      (await act('open', 1, { account: 'B', amount: 0, mode: 'server', owner: 'counter' })).status,
    ).toBe(200)
    const pay = async (
      amount: number,
      actor: string,
      method: 'cash' | 'card',
      tip: number,
      change = 0,
    ) => {
      const op = id()
      await db.transaction().execute(async (tx) => {
        await tx.insertInto('commands').values({ id: op, result: null, fingerprint: 'test' }).execute()
        await beforeShift(
          tx,
          {
            kind: 'takePayment',
            dayId: day,
            actor,
            terminal: 'POS-01',
            commandId: op,
            planId: 'check',
            quote: '3',
            shares: [{ billId: 'check', principal: amount - tip }],
            tip,
            tendered: amount + change,
            method,
            scenario: 'success',
          },
          at,
        )
        const body = {
          id: op,
          paymentId: op,
          dayId: day,
          action: 'charge',
          status: 'succeeded',
          method,
          actor,
          amount,
          tip,
          change,
          tendered: amount + change,
          orderIds: [],
          shares: [],
          terminal: 'POS-01',
          deviceId: '',
          at,
        }
        await sql`INSERT INTO m7_ops(id,body) VALUES(${op},${JSON.stringify(body)})`.execute(tx)
      })
      return op
    }
    await pay(2740, 'manager', 'cash', 0, 260)
    await pay(20000, 'counter', 'cash', 0)
    const reference = await pay(3000, 'manager', 'card', 2000)
    expect((await act('deposit', 5, { amount: 500 })).status).toBe(200)
    expect(
      (await act('expense', 6, { amount: 200, category: 'purchase', attachment: 'receipt' })).status,
    ).toBe(200)
    expect(
      (await act('tip', 7, { mode: 'offset', reference, account: 'B', owner: 'counter' })).status,
    ).toBe(200)
    expect((await act('tip', 8, { mode: 'cash', reference, owner: 'counter' })).status).toBe(409)
    expect((await state()).balances[1]?.expected).toBe(18000)
    expect((await act('transfer', 8, { target: 'B', amount: 1000 })).status).toBe(200)
    expect((await state()).balances.map((s) => s.expected)).toEqual([12040, 19000])
    expect(await state()).toMatchObject({ net: 25740, expenses: 200 })
  } finally {
    await db.destroy()
  }
})

it('M8-01 scheduled opening runs once and first shift never fabricates its float', async () => {
  const db = await initialize(':memory:')
  try {
    const schedule = {
      action: 'schedule',
      day: 'policy',
      revision: 0,
      id: id(),
      mode: 'scheduled',
      target: '08:30',
    }
    expect((await m8(db, schedule, manager)).status).toBe(200)
    await tickM8(db, '2027-02-01T13:29:00Z')
    expect(await db.selectFrom('days').select('id').execute()).toHaveLength(0)
    await tickM8(db, '2027-02-01T13:30:00Z')
    await tickM8(db, '2027-02-01T13:31:00Z')
    expect(await db.selectFrom('days').select('id').execute()).toHaveLength(1)
    expect((await m8(db, { action: 'view' }, manager)).body).toMatchObject({ balances: [] })
  } finally {
    await db.destroy()
  }
  const fresh = await initialize(':memory:')
  try {
    const start = { action: 'open', id: id(), day: 'new', revision: 0, owner: 'manager', account: 'A' }
    expect((await m8(fresh, start, manager)).status).toBe(409)
    expect(await fresh.selectFrom('days').select('id').execute()).toHaveLength(0)
    expect((await m8(fresh, { ...start, amount: 10000 }, manager)).status).toBe(200)
    expect((await m8(fresh, { action: 'view' }, manager)).body).toMatchObject({
      balances: [{ expected: 10000 }],
    })
  } finally {
    await fresh.destroy()
  }
})
