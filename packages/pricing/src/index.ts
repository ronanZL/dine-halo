import type { Modifier } from './menu.ts'
import { cents, type Money } from '@dinehalo/domain-primitives'
import { taxCents } from './settings.ts'
export * from './settings.ts'
export * from './menu.ts'
export * from './shares.ts'
export type Option = {
  ref?: string
  pool?: string
  blocked?: boolean
  id: string
  zh: string
  en: string
  extra: number
}
export type Offer = {
  retained?: number[]
  productId?: string
  station?: string
  alias?: string
  modifiers?: Modifier[]
  categories?: string[]
  basis?: string
  source?: string
  tax?: number
  family?: boolean
  distinct?: boolean
  lunchOnly?: boolean
  lunchOpen?: boolean
  lunchHours?: string
  zone?: string
  pool?: string
  blocked?: string
  units?: number
  spec?: string

  code: string
  zh: string
  en: string
  base: number
  revision: number
  groups: { id: string; zh: string; defaultId?: string; options: Option[] }[]
}
export class InvalidChoice extends Error {}
export type Deal = { mode: 'fixed' | 'percent'; value: number }
export type PickPath = {
  group: string
  option: string
  position: number
  quantity: 1
  parent?: string
}
export function selectionPaths(offer: Offer, ids: string[]): PickPath[] {
  return offer.groups.map((g, i) => {
    const option = g.options.find((v) => ids.includes(v.id))
    if (!option) throw new InvalidChoice()
    const parent =
      offer.family && g.id.startsWith('method')
        ? offer.groups[i - 1]?.options.find((o) => ids.includes(o.id))?.id
        : undefined
    return {
      group: g.id,
      option: option.id,
      position: offer.family ? Math.floor(i / 2) + 1 : i + 1,
      quantity: 1,
      ...(parent ? { parent } : {}),
    }
  })
}
export type PriceSnapshot = ReturnType<typeof rawPrice> & {
  paths?: PickPath[]
  station?: string
  units?: number
  spec?: string
  productId?: string
  discount?: number
  deal?: Deal
  whole?: boolean
  basis?: string
  added?: string
  source?: string
  replaces?: string
  keep?: number[]
  note?: string
}
export function price(offer: Offer, ids: string[], taxBps: number): PriceSnapshot {
  return rawPrice(offer, ids, taxBps)
}
function rawPrice(offer: Offer, ids: string[], taxBps: number) {
  if (ids.length !== offer.groups.length || new Set(ids).size !== ids.length) throw new InvalidChoice()
  const choices = offer.groups.map((group) => {
    const matches = group.options.filter((o) => ids.includes(o.id))
    if (matches.length !== 1 || !matches[0]) throw new InvalidChoice()
    return { ...matches[0], group: group.id }
  })
  if (new Set(choices.map((c) => c.id)).size !== ids.length) throw new InvalidChoice()
  for (const [i, g] of (offer.modifiers ?? []).entries()) {
    const refs = choices.filter((c) => c.group.startsWith('g' + i + 's') && c.ref).map((c) => c.ref)
    const kinds = new Set(refs)
    if (
      refs.length < g.min ||
      refs.length > g.max ||
      kinds.size < g.minKinds ||
      kinds.size > g.maxKinds ||
      [...kinds].some((k) => refs.filter((v) => v === k).length > g.perItem)
    )
      throw new InvalidChoice()
  }
  if (offer.distinct && choices[0]?.pool === choices[2]?.pool) throw new InvalidChoice()
  const extra = cents(choices.reduce((sum, o) => sum + cents(o.extra), 0))
  const subtotal = cents(cents(offer.base) + extra)
  const tax = cents(taxCents(subtotal, taxBps))
  const amount: Money = { currency: 'USD', cents: cents(subtotal + tax) }
  const { code, en, zh, base, revision } = offer
  return {
    code,
    en,
    zh,
    base,
    revision,
    choices,
    ...(offer.basis
      ? {
          paths: selectionPaths(offer, ids),
          station: offer.station!,
          spec: offer.spec!,
          units: offer.units ?? 1,
          productId: offer.productId!,
        }
      : {}),
    extra,
    subtotal,
    taxBps,
    tax,
    currency: amount.currency,
    total: amount.cents,
  }
}
export function reduction(amount: number, d: Deal) {
  const n = d.mode === 'fixed' ? d.value : Number((BigInt(amount) * BigInt(d.value) + 5000n) / 10000n)
  if (!Number.isSafeInteger(n) || n <= 0 || n >= amount) throw new InvalidChoice()
  return n
}
export function allocate(amounts: number[], value: number) {
  const sum = BigInt(amounts.reduce((a, b) => a + b, 0))
  if (value <= 0 || BigInt(value) >= sum) throw new InvalidChoice()
  const parts = amounts.map((v, i) => ({ i, n: BigInt(v) * BigInt(value) }))
  const shares = parts.map((p) => Number(p.n / sum))
  const left = value - shares.reduce((a, b) => a + b, 0)
  for (const p of parts.sort((a, b) => Number((b.n % sum) - (a.n % sum))).slice(0, left))
    shares[p.i] = shares[p.i]! + 1
  return shares
}
export function distribute(lines: PriceSnapshot[], deal: Deal | undefined, whole: boolean) {
  const amounts = lines.map((l) => l.subtotal)
  const shares =
    deal && whole
      ? allocate(
          amounts,
          reduction(
            amounts.reduce((a, b) => a + b, 0),
            deal,
          ),
        )
      : undefined
  return lines.map((line, i) => discounted(line, deal, shares?.[i]))
}
export function discounted(line: PriceSnapshot, deal?: Deal, share?: number): PriceSnapshot {
  const result = { ...line }
  delete result.discount
  delete result.deal
  delete result.whole
  const discount = share ?? (deal ? reduction(line.subtotal, deal) : 0)
  const net = cents(line.subtotal - discount)
  const tax = cents(taxCents(net, line.taxBps))
  return {
    ...result,
    ...(deal ? { deal, discount, whole: share !== undefined } : {}),
    tax,
    total: cents(net + tax),
  }
}
export { checkTargets, frozenCheckTotals } from './allocation.ts'
