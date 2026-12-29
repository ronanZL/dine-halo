import { expect, it } from 'vitest'
import { base, close, fail, ok, start, state, send, restart } from './harness.ts'
import { live, item } from './split-fixture.ts'

it('D07 unknown receipt survives restart and blocks a second station from clearing or sealing', async () => {
  const r = await start()
  const portion = await item(r, 'T01')
  await ok(send(await live(r), portion))
  const checkId = (await state()).orders[0]!.check!.id
  const payment = {
    ...base(),
    ...(await live(r)),
    kind: 'cash' as const,
    checkId,
    tendered: 300,
    requireReceipt: true,
  }
  const paid = await ok(payment)
  await restart()
  const snapshot = await state()
  expect(snapshot.closing?.pending).toMatchObject([
    { commandId: payment.commandId, paymentId: paid.paymentId, paid: 250, terminal: 'POS-01' },
  ])
  const clear = snapshot.dining!.sessions.map(({ sessionId, version }) => ({ sessionId, version }))
  const peer = { ...close(r.dayId), terminal: 'POS-02', revision: snapshot.closing!.revision, clear }
  await fail(peer, 'UNFINISHED')
  await fail(
    { ...base(), terminal: 'POS-02', dayId: r.dayId, kind: 'clearTables', targets: clear },
    'UNFINISHED',
  )
  expect(await ok(payment)).toEqual(paid)
  const ack = { ...base(), dayId: r.dayId, kind: 'confirmCash' as const, paymentId: paid.paymentId! }
  const done = await ok(ack)
  await fail(peer, 'VERSION_CONFLICT')
  await ok({ ...peer, ...base(), revision: (await state()).closing!.revision })
  expect(await ok(ack)).toEqual(done)
  expect((await state()).days[0]!.report).toMatchObject({ net: 250, metrics: { payments: 1 } })
})

it('F09 double confirmation uses the original reviewed session versions and records the clearing terminal', async () => {
  const r = await start()
  const portion = await item(r, 'T01')
  await ok(send(await live(r), portion))
  const checkId = (await state()).orders[0]!.check!.id
  await ok({ ...base(), ...(await live(r)), kind: 'cash', checkId, tendered: 250 })
  const preview = await state()
  const clear = preview.dining!.sessions.map(({ sessionId, version }) => ({ sessionId, version }))
  await fail({ ...close(r.dayId), clear }, 'VERSION_CONFLICT')
  const c = { ...close(r.dayId), revision: preview.closing!.revision, clear, terminal: 'POS-M47' }
  const receipt = await ok(c)
  expect(receipt.cleared).toMatchObject([{ tableId: 'A03' }])
  await restart()
  expect(await ok(c)).toEqual(receipt)
  await fail({ ...c, clear: [{ ...clear[0]!, version: 1 }] }, 'COMMAND_MISMATCH')
  const result = await state()
  expect(result.days[0]!.report!.metrics!.events).toContainEqual(
    expect.objectContaining({
      terminal: c.terminal,
      kind: 'clearTables',
      detail: expect.stringContaining('A03'),
    }),
  )
  expect(result.audit.filter((e) => e.kind === 'closeDay' && e.outcome === 'success')).toHaveLength(1)
})
