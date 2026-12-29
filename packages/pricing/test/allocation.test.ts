import { expect, it } from 'vitest'
import { checkTargets, frozenCheckTotals } from '../src/allocation.ts'

it('B04 divides the entire balance before assigning individual portions', () => {
  const { total } = frozenCheckTotals(
    [
      { subtotal: 1295, tax: 0, total: 1295 },
      { subtotal: 1445, tax: 0, total: 1445 },
    ],
    2740,
  )
  const targets = checkTargets(total, [1, 1, 1])
  expect(targets).toEqual([914, 913, 913])
  expect(total - targets[0]!).toBe(1826)
})

it('B06 preserves both original discounted amounts and their frozen taxes', () => {
  const check = frozenCheckTotals(
    [
      { subtotal: 1295, discount: 95, tax: 99, total: 1299 },
      { subtotal: 1445, discount: 105, tax: 111, total: 1451 },
    ],
    2750,
  )
  expect(check).toEqual({ subtotal: 2740, discount: 200, net: 2540, tax: 210, total: 2750 })
  expect(checkTargets(check.total, [1, 1, 1])).toEqual([917, 917, 916])
})

it('B20 orders residual cents by descending remainder then stable input position', () => {
  expect(checkTargets(1001, [2, 1])).toEqual([667, 334])
  expect(checkTargets(1201, [1, 1])).toEqual([601, 600])
  const max = Number.MAX_SAFE_INTEGER
  expect(checkTargets(max, [max, max])).toEqual([2 ** 52, 2 ** 52 - 1])
  expect(checkTargets(3, [max - 1, max])).toEqual([1, 2])
})

it('conserves the balance and respects each exact quota for varied integer weights', () => {
  for (const weights of [[1], [1, 1, 1], [4, 3, 2, 1], [1, 7, 5], [6, 6, 4, 6]]) {
    const sum = weights.reduce((a, b) => a + b, 0)
    for (let total = sum; total < sum * 3; total++) {
      const shares = checkTargets(total, weights)
      expect(shares.reduce((a, b) => a + b, 0)).toBe(total)
      for (const [i, weight] of weights.entries()) {
        expect(Math.abs(shares[i]! * sum - total * weight)).toBeLessThan(sum)
      }
    }
  }
})

it('B21 combines frozen portions from multiple orders without extending the first discount', () => {
  const check = frozenCheckTotals(
    [
      { subtotal: 6000, discount: 1200, tax: 480, total: 5280 },
      { subtotal: 3000, discount: 600, tax: 120, total: 2520 },
      { subtotal: 1000, discount: 200, tax: 0, total: 800 },
      { subtotal: 1000, tax: 0, total: 1000 },
    ],
    9600,
  )
  expect(check).toEqual({ subtotal: 11000, discount: 2000, net: 9000, tax: 600, total: 9600 })
  expect(checkTargets(check.total, [1, 1])).toEqual([4800, 4800])
})

it('B07 rejects empty, fractional or non-positive weights, invalid cents and zero-due checks', () => {
  for (const weights of [[], [1, 0], [-1, 1], [1.5], [NaN], [Infinity], [2 ** 53]]) {
    expect(() => checkTargets(100, weights)).toThrow(RangeError)
  }
  for (const total of [0, -1, 2.5, 2 ** 53]) {
    expect(() => checkTargets(total, [1])).toThrow(RangeError)
  }
  expect(() => checkTargets(2, [1, 1, 1])).toThrow(RangeError)
  expect(() => checkTargets(5, [100, 1])).toThrow(RangeError)
})

it('keeps an empty voided balance distinct from missing, inconsistent or unsafe values', () => {
  expect(frozenCheckTotals([], 0).total).toBe(0)
  expect(() => frozenCheckTotals([], 1)).toThrow(RangeError)
  const line = { subtotal: 100, tax: 0, total: 100 }
  expect(() => frozenCheckTotals([line], 99)).toThrow(RangeError)
  expect(() =>
    frozenCheckTotals(
      [
        { ...line, total: 99 },
        { ...line, total: 101 },
      ],
      200,
    ),
  ).toThrow(RangeError)
  expect(() => frozenCheckTotals([{ ...line, discount: 101, tax: 101 }], 100)).toThrow(RangeError)
  expect(() => frozenCheckTotals([{ ...line, discount: 0.5, tax: 0.5 }], 100)).toThrow(RangeError)
  const huge = {
    subtotal: Number.MAX_SAFE_INTEGER,
    discount: Number.MAX_SAFE_INTEGER - 1,
    tax: 0,
    total: 1,
  }
  expect(() => frozenCheckTotals([huge, huge], 2)).toThrow(RangeError)
})
