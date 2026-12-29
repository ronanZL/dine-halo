import { cents } from '@dinehalo/domain-primitives'
import { apportion, frozenCheckTotals, quotas } from './allocation.ts'

export type ShareLine = {
  portionId: string
  subtotal: number
  discount?: number
  tax: number
  total: number
}
export type ShareTarget = { bill: number; value?: number; seats?: string[] }
export type ShareRule = {
  portionIds: string[]
  method: 'people' | 'selected' | 'equal' | 'percent' | 'weights' | 'amounts' | 'single' | 'remainder'
  targets: ShareTarget[]
  extras?: number[]
}
export type SharePiece = Required<ShareLine> & { bill: number }

function validate(ok: unknown): asserts ok {
  if (!ok) throw new RangeError('Invalid share allocation')
}

function positive(n: number | undefined): number {
  validate(n !== undefined && Number.isSafeInteger(n) && n > 0)
  return n
}

function sum(values: readonly number[]) {
  return cents(values.reduce((a, b) => a + b, 0))
}

// The order in the saved rule, not the current display order, breaks ties.
function destinations(total: number, rule: ShareRule) {
  const { targets, method } = rule
  const people = method === 'people' || method === 'selected'
  const seats = new Set<string>()
  const indices = new Map<number, number>()
  validate(targets.length > 0)
  for (const [i, t] of targets.entries()) {
    validate(Number.isSafeInteger(t.bill) && t.bill >= 0 && !indices.has(t.bill))
    indices.set(t.bill, i)
    if (t.seats !== undefined) {
      validate(people && t.seats.length <= positive(t.value))
      for (const seat of t.seats) {
        validate(seat.trim().length > 0 && !seats.has(seat))
        seats.add(seat)
      }
    }
    if (method === 'single' || method === 'equal' || (method === 'remainder' && i > 0))
      validate(t.value === undefined)
  }

  let amounts: number[]
  const defaults: number[] = []
  const allowance = new Map<number, number>()
  if (method === 'amounts') {
    amounts = targets.map((t) => positive(t.value))
  } else if (method === 'single') {
    validate(targets.length === 1)
    amounts = [total]
  } else if (people) {
    // Divide by individual guest first, then collect their shares per bill.
    const counts = targets.map((t) => positive(t.value))
    const count = sum(counts)
    validate(count <= 2147483647)
    const base = BigInt(total) / BigInt(count)
    let remaining = Number(BigInt(total) % BigInt(count))
    validate(remaining <= 100000)
    amounts = counts.map((size, i) => {
      const bill = targets[i]!.bill
      allowance.set(bill, size)
      const extra = Math.min(remaining, size)
      for (let n = 0; n < extra; n++) defaults.push(bill)
      remaining -= extra
      return Number(base * BigInt(size))
    })
  } else {
    validate(
      method === 'equal' || method === 'remainder' || method === 'weights' || method === 'percent',
    )
    const start = method === 'remainder' ? 1 : 0
    const fixed = start ? positive(targets[0]!.value) : 0
    validate(total > fixed && targets.length > start)
    const weights = targets
      .slice(start)
      .map((t) => (method === 'equal' || start ? 1 : positive(t.value)))
    if (method === 'percent') validate(sum(weights) === 10000)
    const q = quotas(total - fixed, weights)
    amounts = start ? [fixed, ...q.targets] : q.targets
    for (const index of q.ranked) {
      const bill = targets[index + start]!.bill
      allowance.set(bill, 1)
      if (defaults.length < q.remaining) defaults.push(bill)
    }
  }
  const extras = rule.extras ?? defaults
  validate(extras.length <= 100000 && extras.length === defaults.length)
  for (const bill of extras) {
    const available = allowance.get(bill) ?? 0
    validate(available > 0)
    allowance.set(bill, available - 1)
    const i = indices.get(bill)!
    amounts[i] = amounts[i]! + 1
  }
  validate(amounts.every((a) => a > 0) && sum(amounts) === total)
  return { amounts, extras: [...extras] }
}

function unpaid(lines: readonly ShareLine[], rule: ShareRule, locked: readonly SharePiece[]) {
  const source = new Map(lines.map((l) => [l.portionId, l]))
  validate(source.size === lines.length)
  const rows = new Map<string, Required<ShareLine>>()
  for (const id of rule.portionIds) {
    const row = source.get(id)
    validate(id.length && row && !rows.has(id))
    const { subtotal, discount = 0, tax, total } = row
    rows.set(id, { portionId: id, subtotal, discount, tax, total })
  }
  const selected = [...rows.values()]
  frozenCheckTotals(selected, sum(selected.map((l) => l.total)))
  const paidBills = new Map<number, Set<string>>()
  for (const p of locked) {
    const row = rows.get(p.portionId)
    const ids = paidBills.get(p.bill) ?? new Set<string>()
    validate(row && !ids.has(p.portionId) && Number.isSafeInteger(p.bill) && p.bill >= 0)
    ids.add(p.portionId)
    paidBills.set(p.bill, ids)
    frozenCheckTotals([p], p.total)
    for (const key of ['subtotal', 'discount', 'tax', 'total'] as const)
      row[key] = cents(row[key] - p[key])
    if (!row.subtotal && !row.tax) rows.delete(p.portionId)
  }
  validate(!rule.targets.some((t) => paidBills.has(t.bill)))
  const outstanding = [...rows.values()]
  const { total } = frozenCheckTotals(outstanding, sum(outstanding.map((l) => l.total)))
  return { outstanding, total }
}

export function allocateShares(
  lines: readonly ShareLine[],
  rule: ShareRule,
  locked: readonly SharePiece[] = [],
): { pieces: SharePiece[]; extras: number[] } {
  const { outstanding, total } = unpaid(lines, rule, locked)
  const { amounts, extras } = destinations(total, rule)
  const pieces = locked.map((p) => ({ ...p }))
  const remaining = amounts.slice()
  // Divide each line against the remaining capacities. A quota can never
  // exceed its capacity, and the last row consumes the exact balance.
  for (const row of outstanding) {
    if (!row.subtotal && !row.tax) {
      // Keep a free side traceable without multiplying it across guests.
      pieces.push({ ...row, bill: rule.targets[0]!.bill })
      continue
    }
    const indices = remaining.flatMap((v, i) => (v || !row.total ? [i] : []))
    const values = apportion(
      row.total,
      indices.map((i) => (row.total ? remaining[i]! : amounts[i]!)),
    )
    const active = indices.flatMap((i, j) => (values[j] || !row.total ? [{ i, value: values[j]! }] : []))
    // A fully discounted item has no cash weight. Retain its original
    // discount and gross in proportion to the whole check targets.
    const weights = active.map(({ i, value }) => value || amounts[i]!)
    const taxes = apportion(row.tax, weights)
    const discounts = apportion(row.discount, weights)
    for (const [j, { i, value }] of active.entries()) {
      const tax = taxes[j]!,
        discount = discounts[j]!
      if (!value && !discount) continue
      remaining[i] = cents(remaining[i]! - value)
      pieces.push({
        bill: rule.targets[i]!.bill,
        portionId: row.portionId,
        subtotal: cents(value - tax + discount),
        discount,
        tax,
        total: value,
      })
    }
  }
  validate(remaining.every((v) => v === 0))
  return { pieces, extras }
}
