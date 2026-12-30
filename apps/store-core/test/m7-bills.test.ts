import { expect, it } from 'vitest'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { add, base, fail, file, ok, restart, start, state } from './harness.ts'
import { command, empty, equal, friedRice, live, plan } from './split-fixture.ts'

async function sample(shared = false) {
  const r = await start()
  const [a, b] = await friedRice(r)
  await ok(
    shared
      ? await command([r], empty(2), equal([a, b], 0, 1))
      : await command([r], [{ portionIds: [a] }, { portionIds: [b] }]),
  )
  const p = await plan()
  const shares = p.bills.map((b) => ({ billId: b.id, principal: b.total }))
  const payment = {
    ...base(),
    dayId: r.dayId,
    kind: 'takePayment' as const,
    method: 'cash' as const,
    planId: p.id,
    quote: p.quote!,
    shares,
    tendered: 2740,
    tip: 0,
    scenario: 'success' as const,
  }
  return { r, a, b, p, payment }
}

it('M7 A02/A06 freezes each partial bill across restart and blocks legacy bypasses', async () => {
  const { r, p, payment } = await sample()
  const [a, b] = payment.shares
  await ok({ ...payment, shares: [a!, { ...b!, principal: 500 }], tendered: 1795 })
  await restart()
  const current = await plan()
  expect(current.bills.map((bill) => bill.id)).toEqual([b!.billId])
  await fail({ ...payment, ...base() }, 'VERSION_CONFLICT')
  await fail(
    {
      ...base(),
      kind: 'payBills',
      dayId: r.dayId,
      planId: p.id,
      quote: current.quote!,
      billIds: [b!.billId],
      tendered: 1445,
    },
    'PAID_LOCK',
  )
  await fail(
    {
      ...base(),
      kind: 'resetSplit',
      dayId: r.dayId,
      targets: [{ orderId: r.orderId, version: (await live(r)).version }],
    },
    'PAID_LOCK',
  )
  await ok({
    ...payment,
    ...base(),
    quote: current.quote!,
    shares: [{ ...b!, principal: 945 }],
    tendered: 945,
  })
  expect((await state()).orders.find((o) => o.id === r.orderId)?.status).toBe('paid')
})

it('M7 A05 rejects an unconfirmed draft even if allocation totals balance', async () => {
  const { r, a, b, payment, p } = await sample()
  await ok({
    ...(await command(
      [r],
      [
        { id: p.bills[0]!.id, portionIds: [a] },
        { id: p.bills[1]!.id, portionIds: [b] },
      ],
    )),
    confirm: false,
  })
  await fail({ ...payment, quote: (await plan()).quote! }, 'SPLIT_INCOMPLETE')
})

it('M7 A07 routes new dishes to a linked order, keeping unrelated bills payable', async () => {
  const { r, payment, b } = await sample()
  const [first, second] = payment.shares
  await ok({ ...payment, shares: [{ ...first!, principal: 1000 }], tendered: 1000 })
  await fail(add(await live(r)), 'PAID_LOCK')
  await fail({ ...base(), ...(await live(r)), kind: 'discount', mode: 'fixed', value: 10 }, 'PAID_LOCK')
  const extra = await ok({ ...base(), ...(await live(r)), kind: 'addOn' })
  await ok(add({ ...r, orderId: extra.entityId, version: 1 }))
  const current = await plan()
  expect(current.bills[1]?.portionIds).toEqual([b])
  await ok({ ...payment, ...base(), quote: current.quote!, shares: [second!], tendered: 1445 })
  expect((await plan()).bills.map((bill) => bill.id)).toEqual([first!.billId])
})

it.each([false, true])(
  'M7 R01 restores both allocations and protects finished orders (shared %s)',
  async (shared) => {
    const { r, payment } = await sample(shared)
    const [a, b] = payment.shares
    await ok({
      ...payment,
      shares: [a!, { ...b!, principal: 500 }],
      tendered: a!.principal + 800,
      tip: 300,
    })
    const reverse = {
      ...base(),
      dayId: r.dayId,
      kind: 'adjustPayment',
      action: 'void',
      paymentId: payment.commandId,
      revision: 1,
      reason: 'wrong tender',
      approvedBy: 'Demo Chen',
      scenario: 'success',
      shares: [],
      tip: 0,
    } as const
    const db = await initialize(file)
    try {
      const run = (paymentId: string) =>
        execute(
          db,
          { ...reverse, ...base(), paymentId, shares: [] },
          crypto.randomUUID(),
          'relaxed',
          async () => {},
        )
      expect(await run(payment.commandId)).toMatchObject({ ok: true })
      const restored = await plan()
      expect(new Map(restored.bills.map((bill) => [bill.id, bill.total]))).toEqual(
        new Map([
          [a!.billId, shared ? 1370 : 1295],
          [b!.billId, shared ? 1370 : 1445],
        ]),
      )
      if (shared) {
        expect(restored.rules).toHaveLength(2)
        await ok(
          await command(
            [r],
            restored.bills.map((b) => ({ id: b.id, portionIds: [] })),
            ...restored.rules!,
          ),
        )
      }
      const final = { ...payment, ...base(), quote: (await plan()).quote! }
      await ok(final)
      expect(await run(final.commandId)).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } })
    } finally {
      await db.destroy()
    }
  },
)
