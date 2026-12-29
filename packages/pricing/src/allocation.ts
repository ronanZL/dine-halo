import { cents, type Cents } from '@dinehalo/domain-primitives'

// Each weight is a positive integer in the confirmed check order. Split the
// complete balance once so per-portion rounding cannot shift the check targets.
export function quotas(total: number, weights: readonly number[]) {
  const balance = BigInt(cents(total))
  if (!weights.length) throw new RangeError('Missing check weights')
  let denominator = 0n
  for (const weight of weights) {
    if (!Number.isSafeInteger(weight) || weight <= 0) throw new RangeError('Invalid check weight')
    denominator += BigInt(weight)
  }

  const parts = weights.map((weight, index) => {
    const product = balance * BigInt(weight)
    return { index, whole: Number(product / denominator), remainder: product % denominator }
  })
  const targets = parts.map(({ whole }) => whole)
  const remaining = total - targets.reduce((sum, amount) => sum + amount, 0)
  parts.sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  )
  return { targets, ranked: parts.filter((p) => p.remainder > 0n).map((p) => p.index), remaining }
}

export function apportion(total: number, weights: readonly number[]) {
  const { targets, ranked, remaining } = quotas(total, weights)
  for (const index of ranked.slice(0, remaining)) {
    targets[index] = targets[index]! + 1
  }
  return targets.map(cents)
}

export function checkTargets(total: number, weights: readonly number[]): Cents[] {
  const targets = apportion(total, weights)
  if (targets.some((value) => value === 0)) throw new RangeError('Zero-due check')
  return targets
}

type FrozenLine = { subtotal: number; discount?: number; tax: number; total: number }

// Only use recorded amounts. An empty, fully voided check can legitimately
// have a zero due, but no two incorrect portion totals may cancel each other.
export function frozenCheckTotals(lines: readonly FrozenLine[], due: number) {
  let subtotal = 0
  let discount = 0
  let tax = 0
  let total = 0
  for (const line of lines) {
    const gross = cents(line.subtotal)
    const reduction = line.discount === undefined ? 0 : cents(line.discount)
    const net = cents(gross - reduction)
    const levy = cents(line.tax)
    if (net + levy !== cents(line.total)) throw new RangeError('Inconsistent frozen portion')
    subtotal += gross
    discount += reduction
    tax += levy
    total += line.total
  }
  if (total !== cents(due)) throw new RangeError('Inconsistent check due')
  return {
    subtotal: cents(subtotal),
    discount: cents(discount),
    net: cents(subtotal - discount),
    tax: cents(tax),
    total: cents(total),
  }
}
