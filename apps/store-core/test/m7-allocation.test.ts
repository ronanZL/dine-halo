import { describe, expect, it } from 'vitest'
import { allocationBalance, planPayment } from '../src/modules/billing/m7-allocation.ts'

const bill = { due: 2740, paid: 0, pending: 0 }
const bills = new Map([['A', bill]])
const partial = { billId: 'A', principal: 2000 }
const cash = { method: 'cash', tendered: 3000, tip: 0 } as const
const card = { method: 'card', tip: 0 } as const

describe('M7.0 explicit principal allocations', () => {
  it('keeps pending money unpaid and unavailable to either tender', () => {
    const held = { ...bill, paid: 2000, pending: 740 }
    expect(allocationBalance(held)).toEqual({ unpaid: 740, available: 0, locked: true })
    for (const tender of [cash, card]) {
      expect(() =>
        planPayment(new Map([['A', held]]), [{ billId: 'A', principal: 1 }], tender),
      ).toThrow()
    }
    expect(allocationBalance({ ...bill, paid: 2740 }).unpaid).toBe(0)
  })

  it('allows exactly the free balance while original lines remain locked', () => {
    for (const state of [
      { ...bill, pending: 2000 },
      { ...bill, paid: 2000 },
    ]) {
      expect(allocationBalance(state)).toMatchObject({ available: 740, locked: true })
      const held = new Map([['A', state]])
      expect(planPayment(held, [{ billId: 'A', principal: 740 }], cash).change).toBe(2260)
      expect(() => planPayment(held, [{ billId: 'A', principal: 741 }], cash)).toThrow()
    }
    expect(allocationBalance(bill).locked).toBe(false)
  })

  it('charges exactly the specified cross-bill shares, plus a single tip', () => {
    const pair = new Map([
      ['A', { ...bill, due: 2000 }],
      ['B', { ...bill, due: 1500 }],
    ])
    const shares = [partial, { billId: 'B', principal: 500 }]
    expect(planPayment(pair, shares, { ...card, tip: 300 })).toEqual({
      principal: 2500,
      tip: 300,
      total: 2800,
      change: 0,
    })
    expect(() => planPayment(pair, [partial, { billId: 'B', principal: 1501 }], card)).toThrow()
  })

  it('never converts excess cash to a tip and rejects short tender', () => {
    expect(planPayment(bills, [partial], cash).change).toBe(1000)
    expect(planPayment(bills, [partial], { ...cash, tip: 200 }).change).toBe(800)
    expect(() => planPayment(bills, [partial], { ...cash, tip: 1001 })).toThrow()
  })

  it('rejects empty, duplicate and unknown allocations', () => {
    const small = { ...partial, principal: 1 }
    for (const shares of [[], [small, small], [{ ...small, billId: 'B' }]]) {
      expect(() => planPayment(bills, shares, cash)).toThrow()
    }
  })

  it('rejects malformed cents, inconsistent balances and unsafe totals', () => {
    for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => planPayment(bills, [{ ...partial, principal: value }], card)).toThrow()
      expect(() => planPayment(bills, [partial], { ...cash, tendered: value })).toThrow()
      expect(() => planPayment(bills, [partial], { ...card, tip: value })).toThrow()
      expect(() => allocationBalance({ ...bill, pending: value })).toThrow()
    }
    expect(() => allocationBalance({ ...bill, paid: 2000, pending: 741 })).toThrow()
    expect(() => planPayment(bills, [{ ...partial, principal: 0 }], card)).toThrow()
    expect(() => planPayment(bills, [partial], { ...card, tip: Number.MAX_SAFE_INTEGER })).toThrow()
  })
})
