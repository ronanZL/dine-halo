import { demoManager, type Command } from '@dinehalo/contracts'
import { demoMenu, type ShareRule } from '@dinehalo/pricing'
import { add, base, ok, seat, send, state, type Ref } from './harness.ts'
const approval = { approvedBy: demoManager, reason: 'Q6' } as const
const plan = async () => (await state()).splits![0]!
const totals = async () => (await plan()).bills.map((b) => b.total)
async function menuWith(...prices: [string, number, number?][]) {
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  for (const [code, price, tax] of prices) {
    const product = menu.products.find((p) => p.code === code)!
    product.base = price
    if (tax !== undefined) product.tax = tax
  }
  await ok({
    ...base(),
    kind: 'activate',
    ...approval,
    menu,
    revision: (await state()).catalog.revision,
  })
}
async function live(r: Ref) {
  const order = (await state()).orders.find((o) => o.id === r.orderId)!
  return { ...r, version: order.version }
}
async function item(
  r: Ref,
  code: string,
  options: { seatNo?: number; shared?: boolean; choices?: string[] } = {},
) {
  const offer = (await state()).menu.find((o) => o.code === code)!
  return (
    await ok({
      ...add(await live(r), []),
      code,
      revision: offer.revision,
      ...(offer.basis ? { basis: offer.basis } : {}),
      ...options,
    })
  ).portionId!
}
async function other(r: Ref) {
  const orderId = (await ok({ ...seat(r.dayId), tableId: 'A05', actor: demoManager })).entityId
  return { ...r, orderId, version: 1 }
}
async function friedRice(r: Ref) {
  const a = await item(r, 'C12', { choices: ['egg', 'white'] })
  const b = await item(r, 'C12', { choices: ['egg', 'fried'] })
  await ok(send(await live(r), a, b))
  return [a, b] as const
}
async function discount(r: Ref, value: number) {
  await ok({ ...base(), ...(await live(r)), ...approval, kind: 'discount', mode: 'fixed', value })
}
type Save = Extract<Command, { kind: 'saveSplit' }>
const empty = (n: number): Save['bills'] => Array.from({ length: n }, () => ({ portionIds: [] }))
const equal = (portionIds: readonly string[], ...indices: number[]): ShareRule => ({
  portionIds: [...portionIds],
  method: 'equal',
  targets: indices.map((bill) => ({ bill })),
})
async function command(refs: Ref[], bills: Save['bills'], ...rules: ShareRule[]): Promise<Save> {
  const targets = (await Promise.all(refs.map(live))).map(({ orderId, version }) => ({
    orderId,
    version,
  }))
  return { ...base(), kind: 'saveSplit', dayId: refs[0]!.dayId, targets, bills, rules, confirm: true }
}
export { command, empty, equal, discount, friedRice, other, item, live, menuWith, plan, totals }
