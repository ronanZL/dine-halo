import type { M7Op, Command, Receipt, Settlement } from '@dinehalo/contracts'
import type { PaymentId, CheckId, PortionId } from '@dinehalo/domain-primitives'
import type { PriceSnapshot } from '@dinehalo/pricing'
import type { Tx } from '../../platform/schema.ts'
import { enqueueJob } from './jobs.ts'
import { readConfig } from './config.ts'

function money(value: number) {
  return '$' + (value / 100).toFixed(2)
}
export async function receiptJobs(tx: Tx, c: Command, r: Receipt, at: number) {
  if ((c.kind !== 'cash' && c.kind !== 'payBills') || !r.paymentId) return
  const { config } = await readConfig(tx)
  const target = config.printers.find((p) => p.id === config.receiptPrinter) ?? null
  const lab = await tx
    .selectFrom('m7_config')
    .select('value')
    .where('key', '=', 'lab')
    .executeTakeFirst()
  const paymentId = r.paymentId as PaymentId
  const label = (zh: string, en: string) =>
    target?.language === 'zh' ? zh : target?.language === 'en' ? en : zh + ' / ' + en
  const store = await tx.selectFrom('stores').select(['zh', 'en']).executeTakeFirstOrThrow()
  const bills: Settlement['bills'] = []
  if (c.kind === 'payBills') {
    const rows = await tx
      .selectFrom('paid_bills')
      .select('detail')
      .where('settlement_id', '=', paymentId)
      .execute()
    for (const row of rows) bills.push(JSON.parse(row.detail) as Settlement['bills'][number])
  } else {
    const { table_id } = await tx
      .selectFrom('payment_service')
      .select('table_id')
      .where('payment_id', '=', paymentId)
      .executeTakeFirstOrThrow()
    const rows = await tx
      .selectFrom('check_allocations')
      .selectAll()
      .where('check_id', '=', c.checkId as CheckId)
      .execute()
    const sum = (key: 'subtotal' | 'discount' | 'tax' | 'total') => rows.reduce((n, l) => n + l[key], 0)
    bills.push({
      id: c.checkId,
      number: 0,
      name: label('整单', 'Order'),
      sourceCheckIds: [c.checkId],
      portionIds: rows.map((l) => l.portion_id),
      subtotal: sum('subtotal'),
      discount: sum('discount'),
      tax: sum('tax'),
      total: sum('total'),
      lines: rows.map((l) => ({
        ...l,
        orderId: c.orderId,
        portionId: l.portion_id,
        tableId: table_id ?? '',
        origin: table_id ?? '',
      })),
    })
  }
  for (const bill of bills) {
    const lines = [
      label(store.zh, store.en),
      new Date(at).toISOString(),
      label('流水', 'Payment') + ' ' + paymentId,
      label('账单', 'Check') + ' ' + (bill.number || bill.id) + ' ' + bill.name,
    ]
    const portions = await tx
      .selectFrom('portions')
      .select(['id', 'snapshot'])
      .where(
        'id',
        'in',
        bill.lines.map((l) => l.portionId as PortionId),
      )
      .execute()
    const map = new Map<string, PriceSnapshot>(
      portions.map((p) => [p.id, JSON.parse(p.snapshot) as PriceSnapshot]),
    )
    for (const line of bill.lines) {
      const p = map.get(line.portionId)!
      const name =
        target?.language === 'zh' ? p.zh : target?.language === 'en' ? p.en : p.zh + ' / ' + p.en
      lines.push([line.tableId, p.code, name, money(line.total)].filter(Boolean).join(' '))
    }
    lines.push(
      label('小计', 'Subtotal') + ' ' + money(bill.subtotal),
      label('优惠', 'Discount') + ' ' + money(bill.discount),
      label('税', 'Tax') + ' ' + money(bill.tax),
      label('应收', 'Due') + ' ' + money(bill.total),
      label('本次合计', 'Paid') + ' ' + money(c.tendered - r.change!),
      label('交入', 'Tendered') + ' ' + money(c.tendered),
      label('找零', 'Change') + ' ' + money(r.change!),
    )
    await enqueueJob(
      tx,
      'receipt',
      {
        target,
        title: (lab?.value === '1' ? '模拟 SIMULATION · ' : '') + '现金收据 / CASH RECEIPT',
        lines,
        receiptId: bill.id,
      },
      at,
      null,
      null,
      !target || !config.autoReceipt,
    )
  }
}

export async function paymentSlip(tx: Tx, op: M7Op, at: number, simulation: boolean) {
  const { config } = await readConfig(tx)
  const target = config.printers.find((p) => p.id === config.receiptPrinter) ?? null
  const lines = [
    op.at,
    op.method.toUpperCase() + ' ' + op.action.toUpperCase(),
    op.id,
    'Payment ' + op.paymentId,
    ...op.shares.map((s) => 'Check ' + s.billId + ' ' + money(s.principal)),
    'Tip ' + (op.tip === null ? 'Pending' : money(op.tip)),
    'Change in receipts ' + money(op.amount),
  ]
  if (op.action === 'charge' && op.method === 'cash')
    lines.push('Tendered ' + money(op.tendered), 'Change ' + money(op.change))
  await enqueueJob(
    tx,
    'receipt',
    {
      target,
      title: (simulation ? '模拟 SIMULATION · ' : '') + '支付凭据 / PAYMENT',
      lines,
      receiptId: op.id,
    },
    at,
    null,
    null,
    !target || !config.autoReceipt,
  )
}
