import { expect, test } from 'vitest'
import { planAdjustment, type PaidTransaction } from '../src/modules/billing/m7-adjustment.ts'

const card: PaidTransaction = {
  method: 'card',
  paymentDayId: 'first',
  ended: false,
  state: 'settled',
  allocations: [
    { billId: 'A', paid: 2000, refunded: 100 },
    { billId: 'B', paid: 500, refunded: 0 },
  ],
  tip: 300,
  refundedTip: 50,
}
const fresh = { ...card, allocations: [{ billId: 'A', paid: 2000, refunded: 0 }], refundedTip: 0 }
const zero = { kind: 'tip', amount: 0 } as const
const refund = {
  kind: 'refund',
  principal: [
    { billId: 'A', amount: 1900 },
    { billId: 'B', amount: 500 },
  ],
  tip: 250,
} as const
const reverse = { kind: 'void' } as const

test('an ended order can still receive its first tip, including explicit zero', () => {
  const pending = { ...fresh, ended: true, tip: null }
  expect(planAdjustment(pending, zero, 'first')).toMatchObject({ needsApproval: false, delta: 0 })
  expect(planAdjustment(pending, { kind: 'tip', amount: 250 }, 'first').delta).toBe(250)
  expect(() => planAdjustment(pending, { ...refund, principal: [], tip: 0 }, 'first')).toThrow()
})

test('changing a confirmed tip requires approval, including a previous zero', () => {
  expect(planAdjustment({ ...fresh, tip: 0 }, { kind: 'tip', amount: 50 }, 'first').needsApproval).toBe(
    true,
  )
  expect(planAdjustment(fresh, zero, 'first')).toMatchObject({ needsApproval: true, delta: -300 })
  for (const payment of [card, { ...fresh, method: 'cash' as const }, { ...fresh, refundedTip: 1 }]) {
    expect(() => planAdjustment(payment, zero, 'first')).toThrow()
  }
})

test('void restores every allocation, refund never does, even across batches', () => {
  const original = {
    ...card,
    allocations: card.allocations.map((a) => ({ ...a, refunded: 0 })),
    refundedTip: 0,
  }
  expect(planAdjustment(original, reverse, 'first')).toEqual({
    dayId: 'first',
    needsApproval: true,
    delta: -2800,
    restore: [
      { billId: 'A', amount: 2000 },
      { billId: 'B', amount: 500 },
    ],
  })
  for (const method of ['card', 'cash'] as const) {
    expect(planAdjustment({ ...card, method, ended: true }, refund, 'second')).toEqual({
      dayId: 'second',
      needsApproval: true,
      delta: -2650,
      restore: [],
    })
  }
  expect(() => planAdjustment({ ...fresh, ended: true }, reverse, 'first')).toThrow()
  expect(() => planAdjustment(card, reverse, 'first')).toThrow()
  expect(() => planAdjustment(fresh, reverse, 'second')).toThrow()
  expect(() => planAdjustment(fresh, zero, 'second')).toThrow()
})

test('per-bill principal cannot consume another check or tip budget', () => {
  expect(planAdjustment(card, { ...refund, principal: [] }, 'first').delta).toBe(-250)
  const a = { billId: 'A', amount: 1 }
  for (const principal of [
    [],
    [a, a],
    [{ ...a, billId: 'unknown' }],
    ...[0, -1, 0.1, 1901, NaN].map((amount) => [{ ...a, amount }]),
  ]) {
    expect(() => planAdjustment(card, { ...refund, principal, tip: 0 }, 'first')).toThrow()
  }
  expect(() => planAdjustment(card, { ...refund, principal: [a], tip: 251 }, 'first')).toThrow()
  expect(() =>
    planAdjustment({ ...fresh, tip: null }, { ...refund, principal: [a], tip: 0 }, 'first'),
  ).toThrow()
  expect(() =>
    planAdjustment(fresh, { kind: 'tip', amount: Number.MAX_SAFE_INTEGER }, 'first'),
  ).toThrow()
})

test('no adjustment during unresolved operations, after void or without an open day', () => {
  for (const action of [zero, reverse, { ...refund, principal: [] }]) {
    for (const state of ['unresolved', 'voided'] as const) {
      expect(() => planAdjustment({ ...fresh, state }, action, 'first')).toThrow()
    }
    expect(() => planAdjustment(fresh, action, null)).toThrow()
  }
})
