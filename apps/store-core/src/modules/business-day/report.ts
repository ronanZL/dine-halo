import type { DayMetrics, SplitPlan } from '@dinehalo/contracts'
import { cents, type BusinessDayId } from '@dinehalo/domain-primitives'
import type { Tx } from '../../platform/schema.ts'

type Detail = {
  target: string
  tableId: string
  fromTableId: string
  toTableId: string
  from: string
  to: string
  server: string
  changes: { tableId: string; from: string | null; to: string }[]
  members: { source: string }[]
  restored: { tableId: string }[]
  cleared: { tableId: string }[]
  targets: { orderId: string }[]
}

function describe(kind: string, d: Detail) {
  switch (kind) {
    case 'seat':
      return '开桌 ' + d.target
    case 'moveTable':
      return '转桌 ' + d.fromTableId + ' → ' + d.toTableId
    case 'handoff':
      return (
        '交接 ' + d.changes.map((c) => c.tableId + ' ' + (c.from ?? '未指定') + ' → ' + c.to).join(' / ')
      )
    case 'mergeTables':
      return '合桌 ' + d.members.map((m) => m.source).join(' / ') + ' · ' + (d.server ?? '未指定')
    case 'unmergeTables':
      return '解除合桌 ' + d.restored.map((r) => r.tableId).join(' / ')
    case 'vacateTable':
      return '腾桌 ' + d.from + ' → ' + d.to
    case 'clearVacancy':
      return '腾桌清台 ' + d.tableId
    case 'clearTables':
      return '清台 ' + d.cleared.map((c) => c.tableId).join(' / ')
    case 'continueDining':
      return '续点 ' + d.target.slice(0, 8)
  }
}

// Compare the sets of bills carrying each portion. A rename or reconfirmation
// changes no grouping, even if the client created fresh bill identifiers.
type Groups = Map<string, string[]>
function divides(from: Groups, to: Groups) {
  const common = new Map<string, Set<string>>()
  for (const [id, bills] of from) {
    const after = to.get(id)!
    if (after.length > bills.length) return true
    const destinations = new Set(after)
    for (const bill of bills) {
      // A shared side and a private dish can stay together on their
      // original bill even though the side also appears on another bill.
      const prior = common.get(bill)
      const remaining = prior ? new Set([...prior].filter((id) => destinations.has(id))) : destinations
      if (!remaining.size) return true
      common.set(bill, remaining)
    }
  }
  return false
}

function regroup(previous: Groups, origin: Map<string, string>, plans: SplitPlan[], reset: string[]) {
  const after: Groups = new Map()
  for (const plan of plans)
    for (const bill of plan.bills) {
      for (const id of [...bill.portionIds, ...(bill.pieces ?? []).map((p) => p.portionId)]) {
        const list = after.get(id) ?? []
        list.push(bill.id)
        after.set(id, list)
      }
    }
  const restored = new Set(reset)
  if (restored.size)
    for (const [id, order] of origin)
      if (restored.has(order) && previous.has(id) && !after.has(id)) after.set(id, [order])
  const before: Groups = new Map()
  for (const [id, bills] of after) {
    before.set(id, previous.get(id) ?? [origin.get(id)!])
    previous.set(id, bills)
  }
  return { split: divides(before, after), join: divides(after, before) }
}

export async function dayMetrics(tx: Tx, id: BusinessDayId): Promise<DayMetrics> {
  const orders = tx
    .selectFrom('sessions as s')
    .innerJoin('orders as o', 'o.session_id', 's.id')
    .where('s.day_id', '=', id)
  const all = await orders.select(['o.id', 'o.status', 'o.session_id']).orderBy('o.id').execute()
  const paid = new Set(all.filter((o) => o.status === 'paid').map((o) => o.session_id))
  const dining = await tx
    .selectFrom('sessions as s')
    .innerJoin('dining_sessions as d', 'd.session_id', 's.id')
    .where('s.day_id', '=', id)
    .select(['s.id', 'd.guests'])
    .execute()
  const valid = dining.filter((d) => paid.has(d.id))
  const guests = valid.reduce((n, d) => n + (d.guests ?? 0), 0)
  const unknownGuests = valid.filter((d) => d.guests === null).length
  const portions = await orders
    .innerJoin('items as i', 'i.order_id', 'o.id')
    .innerJoin('portions as p', 'p.item_id', 'i.id')
    .leftJoin('dining_sessions as d', 'd.session_id', 's.id')
    .select(['o.id as order', 'p.id', 'p.total', 'p.tax', 'p.status', 'd.session_id'])
    .execute()
  const diningSales = cents(
    portions.reduce((n, p) => (p.session_id && p.status === 'sent' ? n + (p.total - p.tax) : n), 0),
  )
  const perGuest =
    guests && !unknownGuests
      ? Number((2n * BigInt(diningSales) + BigInt(guests)) / (2n * BigInt(guests)))
      : null
  // Never join receipts to their food allocations to count money or checks.
  const legacy = await orders
    .innerJoin('checks as c', 'c.order_id', 'o.id')
    .innerJoin('payments as p', 'p.check_id', 'c.id')
    .select('p.id')
    .orderBy('p.at')
    .execute()
  const settlements = tx.selectFrom('settlements as z').where('z.day_id', '=', id)
  const receipts = await settlements.select('z.id').orderBy('z.at').execute()
  const bills = await settlements
    .innerJoin('paid_bills as b', 'b.settlement_id', 'z.id')
    .select('b.bill_id')
    .execute()
  const paymentIds = [...legacy, ...receipts].map((p) => p.id)
  const returns = await orders
    .innerJoin('tasks as t', 't.order_id', 'o.id')
    .innerJoin('kitchen_tickets as k', 'k.task_id', 't.id')
    .where('k.kind', '=', 'void')
    .select('k.original')
    .execute()
  const audit = tx.selectFrom('audit as a').where('a.day_id', '=', id).where('a.outcome', '=', 'success')
  const actions = await audit
    .select(['a.at', 'a.kind', 'a.actor', 'a.terminal', 'a.detail', 'a.command_id', 'a.entity_id'])
    .orderBy('a.seq')
    .execute()
  const saved = await audit
    .innerJoin('split_plans as p', 'a.command_id', 'p.command_id')
    .where('a.kind', 'in', ['saveSplit', 'resetSplit'])
    .select(['p.command_id', 'p.document'])
    .execute()
  const revisions = Map.groupBy(saved, (r) => r.command_id)
  const origin = new Map<string, string>(portions.map((p) => [p.id, p.order]))
  const previous: Groups = new Map()
  const events: DayMetrics['events'] = []
  let splits = 0,
    joins = 0
  for (const { kind, at, actor, terminal, detail, command_id } of actions) {
    // Contact access has a plain-text audit entry and no reportable sales event.
    if (kind === 'contact') continue
    const d = JSON.parse(detail) as Detail
    const text = describe(kind, d)
    if (text) events.push({ kind, at, actor, terminal, detail: text })
    if (kind !== 'saveSplit' && kind !== 'resetSplit') continue
    const plans = (revisions.get(command_id) ?? []).map((r) => JSON.parse(r.document) as SplitPlan)
    if (kind === 'saveSplit' && !plans.some((p) => p.confirmed)) continue
    const reset = kind === 'resetSplit' ? d.targets.map((t) => t.orderId) : []
    const change = regroup(previous, origin, plans, reset)
    if (change.split) splits++
    if (change.join) joins++
  }
  // Clearing ends a group too. Only an explicit unmerge restores independent parties.
  const separated = new Set(actions.filter((a) => a.kind === 'unmergeTables').map((a) => a.entity_id))
  const members = await tx
    .selectFrom('group_members as m')
    .innerJoin('dining_groups as g', 'g.id', 'm.group_id')
    .where('g.day_id', '=', id)
    .select(['m.session_id', 'm.group_id'])
    .execute()
  const parties = new Map(
    members.filter((m) => !separated.has(m.group_id)).map((m) => [m.session_id, m.group_id]),
  )
  const count = (kind: string) => actions.filter((a) => a.kind === kind).length
  return {
    guests,
    unknownGuests,
    sessions: new Set(valid.map((d) => parties.get(d.id) ?? d.id)).size,
    opens: count('seat'),
    moves: count('moveTable'),
    merges: count('mergeTables'),
    unmerges: count('unmergeTables'),
    cancelled: all.filter((o) => o.status === 'cancelled').length,
    checks: legacy.length + bills.length,
    splits,
    joins,
    payments: paymentIds.length,
    returns: returns.length,
    returnAmount: cents(
      returns.reduce((n, r) => n + (JSON.parse(r.original) as { total: number }).total, 0),
    ),
    adjustments: count('discount'),
    diningSales,
    perGuest,
    emptyVoids: count('cancelEmpty'),
    unsentVoids: count('cancelDraft'),
    sentVoids: count('cancelSent'),
    orderIds: all.map((o) => o.id),
    paymentIds,
    events,
  }
}
