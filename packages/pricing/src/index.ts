import { cents, type Money } from '@dinehalo/domain-primitives'
export type Option = { id: string; zh: string; en: string; extra: number }
export type Offer = {
  code: string
  zh: string
  en: string
  base: number
  revision: number
  groups: { id: string; zh: string; defaultId?: string; options: Option[] }[]
}
export class InvalidChoice extends Error {}
export function price(offer: Offer, ids: string[], taxBps: number) {
  if (ids.length !== offer.groups.length || new Set(ids).size !== ids.length) throw new InvalidChoice()
  const choices = offer.groups.map((group) => {
    const matches = group.options.filter((o) => ids.includes(o.id))
    if (matches.length !== 1 || !matches[0]) throw new InvalidChoice()
    return { ...matches[0], group: group.id }
  })
  if (new Set(choices.map((c) => c.id)).size !== ids.length) throw new InvalidChoice()
  const extra = cents(choices.reduce((sum, o) => sum + cents(o.extra), 0))
  const subtotal = cents(cents(offer.base) + extra)
  if (!Number.isSafeInteger(taxBps) || taxBps < 0) throw new RangeError('Invalid tax rate')
  const tax = cents(Number((BigInt(subtotal) * BigInt(taxBps) + 5000n) / 10000n))
  const amount: Money = { currency: 'USD', cents: cents(subtotal + tax) }
  const { code, en, zh, base, revision } = offer
  return {
    code,
    en,
    zh,
    base,
    revision,
    choices,
    extra,
    subtotal,
    taxBps,
    tax,
    currency: amount.currency,
    total: amount.cents,
  }
}
export type PriceSnapshot = ReturnType<typeof price>
