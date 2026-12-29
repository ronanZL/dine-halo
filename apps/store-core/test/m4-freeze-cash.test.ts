import { expect, it } from 'vitest'
import { autoClear, base, close, fail, ok, sql, start, state } from './harness.ts'
import { command, discount, empty, equal, friedRice, menuWith, plan } from './split-fixture.ts'

it.each([
  [
    'bill header',
    "UPDATE paid_bills SET detail=json_set(detail,'$.subtotal',json_extract(detail,'$.subtotal')+1,'$.discount',json_extract(detail,'$.discount')+1) WHERE rowid=1",
  ],
  [
    'receipt allocation',
    "UPDATE paid_bills SET detail=json_set(detail,'$.lines[0].tax',json_extract(detail,'$.lines[0].tax')+1,'$.lines[0].subtotal',json_extract(detail,'$.lines[0].subtotal')-1) WHERE rowid=1",
  ],
  [
    'source snapshot',
    "UPDATE portions SET snapshot=json_set(snapshot,'$.tax',tax+1,'$.total',total+1) WHERE rowid=1",
  ],
  [
    'duplicate receipt line',
    "UPDATE paid_bills SET detail=json_set(detail,'$.lines[0]',json_extract(detail,'$.lines[1]')) WHERE rowid=1",
  ],
])('D12 refuses to seal an inconsistent %s even when the tender balances', async (_, statement) => {
  await autoClear()
  const r = await start()
  await menuWith(['C12', 1295, 825])
  const ids = await friedRice(r)
  await discount(r, 200)
  await ok(await command([r], empty(3), equal(ids, 0, 1, 2)))
  const p = await plan()
  await ok({
    ...base(),
    kind: 'payBills',
    dayId: r.dayId,
    planId: p.id,
    quote: p.quote!,
    billIds: p.bills.map((b) => b.id),
    tendered: 3000,
  })
  sql(statement)
  await fail(close(r.dayId), 'UNFINISHED')
  const day = (await state()).days[0]!
  expect(day.closed).toBeNull()
  expect(day.report).toBeNull()
})
