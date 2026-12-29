import { expect, it } from 'vitest'
import { checkTargets } from '../src/allocation.ts'
import { allocateShares, type ShareLine, type SharePiece, type ShareRule } from '../src/index.ts'

const line = (total: number, portionId = 'duck'): ShareLine => ({
  portionId,
  total,
  subtotal: total,
  tax: 0,
})
const demo = [
  { portionId: 'rice', subtotal: 1295, discount: 95, tax: 99, total: 1299 },
  { portionId: 'fried', subtotal: 1445, discount: 105, tax: 111, total: 1451 },
]
function rule(
  lines: ShareLine[],
  method: ShareRule['method'],
  values: (number | undefined)[],
): ShareRule {
  return {
    portionIds: lines.map((l) => l.portionId),
    method,
    targets: values.map((value, bill) => (value === undefined ? { bill } : { bill, value })),
  }
}
function even(lines: ShareLine[], n: number) {
  return rule(
    lines,
    'equal',
    Array.from({ length: n }, () => undefined),
  )
}
function balances(pieces: SharePiece[], count: number) {
  return Array.from({ length: count }, (_, i) =>
    pieces.reduce((sum, p) => sum + (p.bill === i ? p.total : 0), 0),
  )
}
function conserved(lines: ShareLine[], pieces: SharePiece[]) {
  expect(new Set(pieces.map((p) => p.bill + ':' + p.portionId)).size).toBe(pieces.length)
  for (const p of pieces) {
    expect(p.subtotal - p.discount + p.tax).toBe(p.total)
    expect(p.subtotal).toBeGreaterThanOrEqual(p.discount)
    expect(
      [p.total, p.tax, p.discount, p.subtotal].every((n) => Number.isSafeInteger(n) && n >= 0),
    ).toBe(true)
  }
  for (const l of lines) {
    const rows = pieces.filter((p) => p.portionId === l.portionId)
    for (const key of ['subtotal', 'discount', 'tax', 'total'] as const) {
      expect(rows.reduce((sum, p) => sum + p[key], 0)).toBe(l[key] ?? 0)
    }
  }
}

it('B04 B06 B23 uses whole-balance targets and freezes paid price, discount and tax', () => {
  const plain = [line(1295, 'white'), line(1445, 'fried')]
  const first = allocateShares(plain, even(plain, 3))
  expect(balances(first.pieces, 3)).toEqual([914, 913, 913])
  conserved(plain, first.pieces)
  const split = allocateShares(demo, even(demo, 3))
  expect(balances(split.pieces, 3)).toEqual([917, 917, 916])
  conserved(demo, split.pieces)
  const paid = split.pieces.filter((p) => p.bill === 0)
  const saved = structuredClone(paid)
  const remaining = allocateShares(
    demo,
    { ...even(demo, 1), method: 'single', targets: [{ bill: 2 }] },
    paid,
  )
  expect(remaining.pieces.filter((p) => p.bill === 0)).toEqual(saved)
  expect(balances(remaining.pieces, 3)).toEqual([917, 0, 1833])
  conserved(demo, remaining.pieces)
})

it('E02 B05 B20 keeps fixed target order and permits reassignment of residual cents only', () => {
  const rows = [line(250, 'tea'), line(1201, 'side')]
  const targets = [{ bill: 2 }, { bill: 1 }]
  const split = (id: string) => allocateShares(rows, { method: 'equal', portionIds: [id], targets })
  expect(balances(split('tea').pieces, 3)).toEqual([0, 125, 125])
  expect(split('side').extras).toEqual([2])
  const selected = allocateShares(rows, {
    method: 'selected',
    portionIds: ['side'],
    targets: [
      { bill: 1, seats: ['A03:2'], value: 1 },
      { bill: 2, seats: ['A05:2'], value: 1 },
    ],
  })
  const totals = balances(selected.pieces, 3)
  expect(totals.map((n, i) => n + [2200, 1100, 1300][i]!)).toEqual([2200, 1701, 1900])
  const change = allocateShares(rows, { method: 'equal', portionIds: ['side'], targets, extras: [1] })
  expect(change.extras).toEqual([1])
  expect(balances(change.pieces, 3)).toEqual([0, 601, 600])
  const weighted = allocateShares([line(1001)], rule([line(1001)], 'weights', [2, 1]))
  expect(balances(weighted.pieces, 2)).toEqual([667, 334])
  expect(weighted.extras).toEqual([1])
})

it('B16 counts people before grouping them by bill, including multiple pennies on one bill', () => {
  const rows = [line(6000)]
  const people = rule(rows, 'people', [2, 1, 1])
  people.targets[0]!.seats = ['A03:1', 'A03:2']
  const base = [3200, 1600, 1700]
  const withSide = (r: ShareRule) =>
    balances(allocateShares(rows, r).pieces, 3).map((v, i) => v + base[i]!)
  expect(withSide(people)).toEqual([6200, 3100, 3200])
  expect(withSide(even(rows, 3))).toEqual([5200, 3600, 3700])
  expect(allocateShares([line(6002)], people).extras).toEqual([0, 0])
  const moved = allocateShares([line(6002)], { ...people, extras: [1, 2] })
  expect(balances(moved.pieces, 3)).toEqual([3000, 1501, 1501])
})

it('B17 limits allocation to selected participants in all advanced modes', () => {
  const rows = [line(4800)]
  for (const [method, values, expected] of [
    ['selected', [1, 1, 1], [1600, 1600, 1600]],
    ['percent', [5000, 3000, 2000], [2400, 1440, 960]],
    ['weights', [2, 1, 1], [2400, 1200, 1200]],
    ['amounts', [2000, 1500, 1300], [2000, 1500, 1300]],
    ['single', [undefined], [4800]],
  ] as const) {
    const result = allocateShares(rows, rule(rows, method, [...values]))
    expect(balances(result.pieces, values.length)).toEqual(expected)
    conserved(rows, result.pieces)
  }
})

it('B18 B19 scopes equal and fixed-first shares without involving any other portion', () => {
  for (const [amounts, expected] of [
    [[12500], [4167, 4167, 4166]],
    [[6000], [3000, 3000]],
    [
      [4800, 1200],
      [2000, 2000, 2000],
    ],
    [[10000], [2500, 2500, 2500, 2500]],
    [
      [12500, 8000],
      [4100, 4100, 4100, 4100, 4100],
    ],
  ] as const) {
    const rows = amounts.map((n, i) => line(n, String(i)))
    const result = allocateShares([...rows, line(500, 'other')], even(rows, expected.length))
    expect(balances(result.pieces, expected.length)).toEqual(expected)
    expect(result.pieces.some((p) => p.portionId === 'other')).toBe(false)
    conserved(rows, result.pieces)
  }
  const rows = [line(6500, 'meal'), line(6000, 'side')]
  const fixed = rule(rows, 'remainder', [5000, undefined, undefined, undefined])
  const result = allocateShares(rows, fixed)
  expect(balances(result.pieces, 4)).toEqual([5000, 2500, 2500, 2500])
  conserved(rows, result.pieces)
  expect(() => allocateShares(rows, rule(rows, 'remainder', [12501, undefined]))).toThrow(RangeError)
})

it('B21 preserves the discount and frozen tax on each original dish across orders', () => {
  const rows = [
    { portionId: 'ten', subtotal: 6000, discount: 1200, tax: 480, total: 5280 },
    { portionId: 'five', subtotal: 3000, discount: 600, tax: 120, total: 2520 },
    { portionId: 'exempt', subtotal: 1000, discount: 200, tax: 0, total: 800 },
    line(1000, 'other'),
  ]
  const result = allocateShares(rows, even(rows, 2))
  expect(balances(result.pieces, 2)).toEqual([4800, 4800])
  expect(result.pieces.filter((p) => p.portionId === 'other').map((p) => p.discount)).toEqual([0, 0])
  conserved(rows, result.pieces)
})

it('B08 B22 B23 reallocates unpaid duck without involving a separate tea or reusing a paid bill', () => {
  const duck = line(4800)
  const original = allocateShares([duck], even([duck], 4))
  expect(balances(original.pieces, 4)).toEqual([1200, 1200, 1200, 1200])
  const paid = original.pieces.find((p) => p.bill === 0)!
  const rows = [duck, line(200, 'tea')]
  const target = { ...even([duck], 2), targets: [{ bill: 1 }, { bill: 2 }] }
  const result = allocateShares(rows, target, [paid])
  expect(balances(result.pieces, 4)).toEqual([1200, 1800, 1800, 0])
  expect(result.pieces).toContainEqual(paid)
  conserved([duck], result.pieces)
  for (const locks of [
    [paid, paid],
    [{ ...paid, discount: 1 }],
    [{ ...paid, total: 5000, subtotal: 5000 }],
    [{ ...paid, tax: 1, subtotal: 1199 }],
  ]) {
    expect(() => allocateShares(rows, target, locks)).toThrow(RangeError)
  }
  expect(() => allocateShares(rows, even([duck], 2), [paid])).toThrow(RangeError)
})

it('preserves tiny lines and fully discounted items without creating a new zero-balance bill', () => {
  const rows = [
    line(2),
    line(1, 'tea'),
    { ...line(0, 'promo'), subtotal: 500, discount: 500 },
    line(0, 'free'),
  ]
  const result = allocateShares(rows, even(rows, 3))
  expect(balances(result.pieces, 3)).toEqual([1, 1, 1])
  expect(result.pieces.filter((p) => p.portionId === 'free')).toHaveLength(1)
  conserved(rows, result.pieces)
  expect(() => allocateShares([line(0)], even([line(0)], 1))).toThrow(RangeError)
})

it('preserves both margins for varied frozen taxes, discounts, weights and paid balances', () => {
  let seed = 20261228
  function next(limit: number) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed % limit
  }
  for (let round = 0; round < 60; round++) {
    const rows = Array.from({ length: 2 + next(6) }, (_, i) => {
      const subtotal = 500 + next(5000),
        discount = next(subtotal),
        tax = next(200)
      return { portionId: String(i), subtotal, discount, tax, total: subtotal - discount + tax }
    })
    const weights = Array.from({ length: 2 + next(5) }, () => 1 + next(7))
    const r = rule(rows, 'weights', weights)
    const { pieces, extras } = allocateShares(rows, r)
    const total = rows.reduce((n, l) => n + l.total, 0)
    const targets = checkTargets(total, weights)
    expect(balances(pieces, weights.length)).toEqual(targets)
    conserved(rows, pieces)
    expect(allocateShares(rows.slice().reverse(), { ...r, extras })).toEqual({ pieces, extras })
    const paid = pieces.filter((p) => p.bill === 0)
    const nextRule = { ...even(rows, 2), targets: [{ bill: 1 }, { bill: 2 }] }
    const result = allocateShares(rows, nextRule, paid)
    expect(balances(result.pieces, 3)).toEqual([
      targets[0],
      ...checkTargets(total - targets[0]!, [1, 1]),
    ])
    expect(result.pieces.filter((p) => p.bill === 0)).toEqual(paid)
    conserved(rows, result.pieces)
  }
})

it('keeps large integer products exact and bounds the number of explicit pennies', () => {
  const max = Number.MAX_SAFE_INTEGER
  const rows = [line(max)]
  const result = allocateShares(rows, rule(rows, 'weights', [max, max]))
  expect(balances(result.pieces, 2)).toEqual([2 ** 52, 2 ** 52 - 1])
  expect(() => allocateShares([line(100001)], rule(rows, 'people', [2147483647]))).toThrow(RangeError)
  expect(() => allocateShares(rows, rule(rows, 'people', [2147483647, 1]))).toThrow(RangeError)
})

it('B07 B19 B20 rejects malformed targets, duplicate seats and invented pennies', () => {
  const rows = [line(5)]
  const base = even(rows, 2)
  for (const r of [
    even(rows, 6),
    even(rows, 0),
    { ...base, portionIds: [] },
    { ...base, portionIds: ['duck', 'duck'] },
    { ...base, portionIds: ['missing'] },
    { ...base, targets: [{ bill: 2 }, { bill: 2 }] },
    { ...base, targets: [{ bill: -1 }] },
    { ...base, targets: [{ bill: 1.5 }] },
    { ...base, extras: [9] },
    { ...base, extras: [] },
    { ...base, extras: [0, 1] },
    {
      ...rule(rows, 'people', [1, 1]),
      targets: [
        { bill: 0, value: 1, seats: ['a'] },
        { bill: 1, value: 1, seats: ['a'] },
      ],
    },
    { ...rule(rows, 'selected', [1]), targets: [{ bill: 0, value: 1, seats: ['a', 'b'] }] },
    rule(rows, 'weights', [0, 1]),
    rule(rows, 'weights', [1.2, 2]),
    rule(rows, 'people', [-1, 2]),
    rule(rows, 'percent', [9000, 900]),
    rule(rows, 'amounts', [2, 4]),
    rule(rows, 'amounts', [2, 2]),
    rule(rows, 'amounts', [0, 5]),
    rule(rows, 'single', [undefined, undefined]),
    rule(rows, 'remainder', [1]),
    { ...rule(rows, 'remainder', [2, undefined, undefined]), extras: [0] },
  ])
    expect(() => allocateShares(rows, r)).toThrow(RangeError)
  expect(() => allocateShares([...rows, ...rows], base)).toThrow(RangeError)
  expect(() =>
    allocateShares([line(6002)], { ...rule(rows, 'people', [2, 1, 1]), extras: [1, 1] }),
  ).toThrow(RangeError)
  expect(() => allocateShares([line(8)], { ...even(rows, 3), extras: [1, 1] })).toThrow(RangeError)
})
