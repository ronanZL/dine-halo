import type { Command, SplitBill, SplitPlan } from '@dinehalo/contracts'
import type { OrderId, Version, BusinessDayId } from '@dinehalo/domain-primitives'
import { allocateShares, type ShareRule, type ShareLine } from '@dinehalo/pricing'
import { Rejected, requireRule } from '../../platform/errors.ts'
import { newId, type Tx } from '../../platform/schema.ts'
import { locations } from '../dining/index.ts'
import { paidByPortion, residual, quotePlan, rotate, locked, guardVoid } from './balances.ts'
import { readOps, balances } from './m7-store.ts'
import { verifyWholeCheck } from './whole.ts'

type Edit = Extract<Command, { kind: 'saveSplit' | 'resetSplit' }>
type Draft = Extract<Edit, { kind: 'saveSplit' }>['bills'][number]
type Current = { plan: SplitPlan; automatic: boolean }

function active(tx: Tx) {
  return tx
    .selectFrom('split_orders as so')
    .innerJoin('orders as o', 'o.id', 'so.order_id')
    .innerJoin('split_plans as sp', (j) =>
      j.onRef('sp.id', '=', 'so.plan_id').onRef('sp.version', '=', 'so.version'),
    )
    .where('o.status', '=', 'sent')
    .select(['sp.document', 'sp.automatic'])
    .distinct()
}

async function current(tx: Tx, ids: OrderId[]): Promise<Current[]> {
  const rows = await active(tx).where('so.order_id', 'in', ids).execute()
  return rows.map((r) => ({ plan: JSON.parse(r.document), automatic: !!r.automatic }))
}

async function policy(tx: Tx) {
  return (await tx.selectFrom('split_policy').select('mode').executeTakeFirstOrThrow()).mode
}
export async function splitState(tx: Tx) {
  const rows = await active(tx).execute()
  return {
    splitMode: await policy(tx),
    splits: await Promise.all(rows.map((r) => quotePlan(tx, JSON.parse(r.document) as SplitPlan))),
  }
}

export async function setSplitMode(tx: Tx, c: Extract<Command, { kind: 'splitMode' }>) {
  requireRule((await policy(tx)) === c.previous, 'VERSION_CONFLICT')
  await tx.updateTable('split_policy').set({ mode: c.mode }).where('id', '=', 1).execute()
  return { entityId: 'split_policy', orderTransition: c.previous + ' -> ' + c.mode }
}

// The frozen amounts are always loaded from Store Core, including for saved drafts.
export async function portions(tx: Tx, ids: OrderId[]) {
  const locked = await paidByPortion(tx, ids)
  const lines = await tx
    .selectFrom('checks as c')
    .innerJoin('check_allocations as a', 'a.check_id', 'c.id')
    .innerJoin('portions as p', 'p.id', 'a.portion_id')
    .where('c.order_id', 'in', ids)
    .where('c.status', '=', 'open')
    .selectAll('a')
    .leftJoin('portion_service as ps', 'ps.portion_id', 'p.id')
    .select(['p.seat_no', 'ps.table_id as origin', 'c.order_id'])
    .orderBy('a.portion_id')
    .execute()
  return lines.flatMap((l) => residual(l, locked))
}
type Lines = Awaited<ReturnType<typeof portions>>

function credit(bill: SplitBill, check: string, amount: Required<Omit<ShareLine, 'portionId'>>) {
  if (!bill.sourceCheckIds.includes(check)) bill.sourceCheckIds.push(check)
  for (const key of ['subtotal', 'discount', 'tax', 'total'] as const) {
    bill[key] += amount[key]
    requireRule(Number.isSafeInteger(bill[key]), 'INVALID_SPLIT')
  }
}

function applyRule(rule: ShareRule, bills: SplitBill[], remaining: Map<string, Lines[number]>) {
  const checks = new Map<string, string>()
  const lines = rule.portionIds.map((portionId) => {
    const line = remaining.get(portionId)
    requireRule(line, 'INVALID_SPLIT')
    remaining.delete(portionId)
    checks.set(portionId, line.check_id)
    const { subtotal, discount, tax, total } = line
    return { subtotal, discount, tax, total, portionId }
  })
  requireRule(
    rule.targets.every((t) => t.bill < bills.length),
    'INVALID_SPLIT',
  )
  let allocation
  try {
    allocation = allocateShares(lines, rule)
  } catch (error) {
    if (error instanceof RangeError) throw new Rejected('INVALID_SPLIT')
    throw error
  }
  for (const piece of allocation.pieces) {
    const bill = bills[piece.bill]!
    bill.pieces ??= []
    bill.pieces.push(piece)
    credit(bill, checks.get(piece.portionId)!, piece)
  }
  return { ...rule, extras: allocation.extras }
}

// A changed source invalidates its whole allocation scope, not unrelated rules.
// Compare every frozen component, since equal totals can hide a tax or discount change.
function unchangedRules(plan: SplitPlan, lines: Lines, changed?: string) {
  const pieces = Map.groupBy(
    plan.bills.flatMap((b) => b.pieces ?? []),
    (p) => p.portionId,
  )
  const current = new Map<string, Lines[number]>(lines.map((p) => [p.portion_id, p]))
  return plan.rules?.filter((rule) =>
    rule.portionIds.every((id) => {
      const line = current.get(id)
      const shares = pieces.get(id)
      return (
        id !== changed &&
        line &&
        shares &&
        (['subtotal', 'discount', 'tax', 'total'] as const).every(
          (key) => shares.reduce((sum, p) => sum + p[key], 0) === line[key],
        )
      )
    }),
  )
}

// Current seats may be selected even when nobody ordered on them. Preserve a
// previous seat reference across a transfer, including a move to a smaller table.
async function validateSeats(
  tx: Tx,
  ids: OrderId[],
  prior: Current[],
  lines: Lines,
  rules: ShareRule[],
) {
  const selected = rules.flatMap((r) => r.targets.flatMap((t) => t.seats ?? []))
  if (!selected.length) return
  const known = new Set(
    prior.flatMap(
      ({ plan }) => plan.rules?.flatMap((r) => r.targets.flatMap((t) => t.seats ?? [])) ?? [],
    ),
  )
  for (const line of lines) if (line.origin && line.seat_no) known.add(line.origin + ':' + line.seat_no)
  const tables = await tx
    .selectFrom('orders as o')
    .innerJoin(locations(tx), 'a.session_id', 'o.session_id')
    .innerJoin('tables as t', 't.id', 'a.table_id')
    .where('o.id', 'in', ids)
    .select(['t.id', 't.seats'])
    .execute()
  for (const seat of selected) {
    if (known.has(seat)) continue
    const [table, n] = seat.split(':')
    requireRule(
      n &&
        seat === table + ':' + n &&
        /^[1-9]\d*$/.test(n) &&
        tables.some((t) => t.id === table && Number(n) <= t.seats),
      'INVALID_SPLIT',
    )
  }
}

async function persist(
  tx: Tx,
  commandId: string,
  ids: OrderId[],
  prior: Current[],
  lines: Lines,
  drafts: Draft[],
  confirm: boolean,
  automatic = false,
  rules: ShareRule[] = [],
) {
  const allowed = new Map(prior.flatMap(({ plan }) => plan.bills.map((b) => [b.id, b] as const)))
  const remaining = new Map<string, Lines[number]>(lines.map((p) => [p.portion_id, p]))
  const bills: SplitBill[] = []
  for (const input of drafts) {
    let previousName = ''
    let identity
    if (input.id) {
      identity = allowed.get(input.id)
      requireRule(identity, 'INVALID_SPLIT')
      previousName = identity.name
      allowed.delete(input.id)
    } else {
      identity = await tx
        .insertInto('split_bills')
        .values({ id: newId<string>() })
        .returningAll()
        .executeTakeFirstOrThrow()
    }
    const bill: SplitBill = {
      id: identity.id,
      number: identity.number,
      name: input.name?.trim() ?? previousName,
      portionIds: input.portionIds,
      sourceCheckIds: [],
      subtotal: 0,
      discount: 0,
      tax: 0,
      total: 0,
    }
    for (const id of input.portionIds) {
      const p = remaining.get(id)
      requireRule(p, 'INVALID_SPLIT')
      remaining.delete(id)
      credit(bill, p.check_id, p)
    }
    bills.push(bill)
  }
  await validateSeats(tx, ids, prior, lines, rules)
  const applied = rules.map((rule) => applyRule(rule, bills, remaining))
  requireRule(
    !confirm || (!remaining.size && bills.every((b) => b.portionIds.length > 0 || b.pieces?.length)),
    'SPLIT_INCOMPLETE',
  )
  // A discounted dish can be free, but cannot become a cash bill on its own.
  requireRule(!confirm || bills.every((b) => b.total > 0), 'INVALID_SPLIT')
  const previous = prior[0]?.plan
  const plan: SplitPlan = {
    id: previous?.id ?? newId<string>(),
    version: (previous?.version ?? 0) + 1,
    orderIds: ids,
    confirmed: confirm,
    ...(applied.length ? { rules: applied } : {}),
    bills,
    unassigned: [...remaining.keys()],
  }
  if (prior.length) {
    const ops = await readOps(tx)
    for (const { plan: previous } of prior) {
      for (const original of previous.bills) {
        if (!locked(ops, original.id)) continue
        const current = bills.find((b) => b.id === original.id)
        // Preserve the original bill, even if another guest changes their seat or dishes.
        requireRule(
          current &&
            plan.id === previous.id &&
            current.name === original.name &&
            current.subtotal === original.subtotal &&
            current.discount === original.discount &&
            current.tax === original.tax &&
            current.total === original.total &&
            JSON.stringify(current.portionIds) === JSON.stringify(original.portionIds) &&
            JSON.stringify(current.pieces) === JSON.stringify(original.pieces),
          'PAID_LOCK',
        )
        // An accepted charge must still be able to finish after its receipt arrives.
        if (balances(ops, original.id).pending > 0) requireRule(plan.confirmed, 'PAID_LOCK')
      }
    }
  }
  await rotate(tx, plan.id)
  await writePlan(tx, commandId, plan, automatic)
  return plan
}
export async function writePlan(tx: Tx, commandId: string, plan: SplitPlan, automatic = false) {
  const ids = plan.orderIds as OrderId[]
  await tx
    .insertInto('split_plans')
    .values({
      id: plan.id,
      version: plan.version,
      command_id: commandId,
      automatic: automatic ? 1 : 0,
      document: JSON.stringify(plan),
    })
    .execute()
  await tx
    .updateTable('split_orders')
    .set({ plan_id: plan.id, version: plan.version })
    .where('order_id', 'in', ids)
    .execute()
  return plan
}

async function bySeat(tx: Tx, commandId: string, id: OrderId, prior: Current[]) {
  const lines = await portions(tx, [id])
  const seats = Map.groupBy(lines, (p) => p.seat_no ?? 0)
  const bills = [...seats.keys()]
    .sort((a, b) => a - b)
    .map((seat) => {
      const name = seat ? '座位 ' + seat : '共享'
      const old = prior[0]?.plan.bills.find((b) => b.name === name)
      return {
        name,
        ...(old ? { id: old.id } : {}),
        portionIds: seats.get(seat)!.map((p) => p.portion_id),
      }
    })
  // Keep the seat mapping editable when an order discount wipes out a seat.
  const payable = [...seats.values()].every((group) => group.some((l) => l.total > 0))
  return persist(tx, commandId, [id], prior, lines, bills, payable, true)
}

export async function advance(tx: Tx, ids: OrderId[]) {
  if (ids.length)
    await tx
      .updateTable('orders')
      .set((eb) => ({ version: eb('version', '+', 1 as Version) }))
      .where('id', 'in', ids)
      .execute()
}

export async function editSplit(tx: Tx, c: Edit) {
  const ids = c.targets.map((t) => t.orderId as OrderId)
  requireRule(new Set(ids).size === ids.length, 'INVALID_SPLIT')
  const rows = await tx
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .innerJoin('split_orders as so', 'so.order_id', 'o.id')
    .where('o.id', 'in', ids)
    .where('s.day_id', '=', c.dayId as BusinessDayId)
    .select(['o.id', 'o.version', 'so.mode', 's.completed', 'o.status'])
    .execute()
  requireRule(rows.length === ids.length, 'INVALID_SPLIT')
  for (const r of rows) {
    requireRule(c.targets.find((t) => t.orderId === r.id)?.version === r.version, 'VERSION_CONFLICT')
    requireRule(r.status === 'sent' && r.completed === null, 'INVALID_SPLIT')
    await verifyWholeCheck(tx, r.id)
  }
  const prior = await current(tx, ids)
  const ops = await readOps(tx)
  guardVoid(ops, ids)
  const checks = await tx.selectFrom('checks').select('id').where('order_id', 'in', ids).execute()
  requireRule(!checks.some((check) => locked(ops, check.id)), 'PAID_LOCK')
  requireRule(
    prior.every(({ plan }) => plan.orderIds.every((o) => ids.includes(o as OrderId))),
    'SPLIT_LINKED',
  )
  const before = prior.map(({ plan }) => ({ id: plan.id, version: plan.version }))
  await advance(tx, ids)
  if (c.kind === 'resetSplit') {
    requireRule(!prior.some(({ plan }) => plan.bills.some((b) => locked(ops, b.id))), 'PAID_LOCK')
    await tx
      .updateTable('split_orders')
      .set({ plan_id: null, version: null })
      .where('order_id', 'in', ids)
      .execute()
    for (const r of rows) {
      if (r.mode === 'seat') await bySeat(tx, c.commandId, r.id, [])
      else if ((await paidByPortion(tx, [r.id])).size) {
        const open = await portions(tx, [r.id])
        if (open.length)
          await persist(
            tx,
            c.commandId,
            [r.id],
            [],
            open,
            [{ portionIds: open.map((p) => p.portion_id) }],
            true,
          )
      }
    }
    return {
      entityId: ids[0]!,
      orderTransition: 'split -> original',
      diningChange: { before, targets: c.targets },
    }
  }
  const lines = await portions(tx, ids)
  requireRule(!c.confirm || lines.length, 'SPLIT_INCOMPLETE')
  const plan = await persist(tx, c.commandId, ids, prior, lines, c.bills, c.confirm, false, c.rules)
  return {
    entityId: plan.id,
    version: plan.version,
    orderTransition: c.confirm ? 'split confirmed' : 'split saved',
    diningChange: { before, targets: c.targets },
  }
}

// Only carry an explicit single owner into a custom bill on send.
// Shared or unknown ownership still requires manual allocation.
export async function syncSplit(tx: Tx, id: OrderId, commandId: string, changed?: string) {
  const order = await tx
    .selectFrom('orders as o')
    .innerJoin('dining_sessions as d', 'd.session_id', 'o.session_id')
    .where('o.id', '=', id)
    .select('o.status')
    .executeTakeFirst()
  if (!order || (order.status !== 'sent' && order.status !== 'paid')) return
  if (order.status === 'sent')
    await tx
      .insertInto('split_orders')
      .values({ order_id: id, mode: await policy(tx), plan_id: null, version: null })
      .onConflict((oc) => oc.column('order_id').doNothing())
      .execute()
  // A return can close just one member. Find its plan through the remaining active members.
  const prior =
    order.status === 'paid'
      ? (
          await active(tx)
            .where(
              'sp.id',
              'in',
              tx.selectFrom('split_orders').select('plan_id').where('order_id', '=', id),
            )
            .execute()
        ).map((r): Current => ({ plan: JSON.parse(r.document), automatic: !!r.automatic }))
      : await current(tx, [id])
  const first = prior[0]
  if (order.status === 'paid' && !first) return
  if (!first || first.automatic) {
    const row = await tx
      .selectFrom('split_orders')
      .where('order_id', '=', id)
      .select('mode')
      .executeTakeFirstOrThrow()
    if (row.mode === 'seat') await bySeat(tx, commandId, id, prior)
    return
  }
  const ids = first.plan.orderIds.filter(
    (member) => order.status !== 'paid' || member !== id,
  ) as OrderId[]
  const lines = await portions(tx, ids)
  const live = new Set<string>(lines.map((l) => l.portion_id))
  const bills = first.plan.bills.map((b) => ({
    ...b,
    portionIds: b.portionIds.filter((p) => live.has(p)),
  }))
  if (lines.length) {
    const owners = await tx
      .selectFrom('pending_bills')
      .selectAll()
      .where(
        'portion_id',
        'in',
        lines.map((l) => l.portion_id),
      )
      .execute()
    for (const [portion, rows] of Map.groupBy(owners, (r) => r.portion_id)) {
      if (rows.length === 1) bills.find((b) => b.id === rows[0]!.bill_id)?.portionIds.push(portion)
    }
    if (owners.length)
      await tx
        .deleteFrom('pending_bills')
        .where(
          'portion_id',
          'in',
          owners.map((o) => o.portion_id),
        )
        .execute()
  }
  await persist(
    tx,
    commandId,
    ids,
    prior,
    lines,
    bills,
    false,
    false,
    unchangedRules(first.plan, lines, changed),
  )
  await advance(
    tx,
    ids.filter((o) => o !== id),
  )
}

export async function checkSplit(tx: Tx, id: OrderId, cash: boolean) {
  const plan = (await current(tx, [id]))[0]?.plan
  if (!plan) return
  if (cash) requireRule(plan.confirmed && plan.unassigned.length === 0, 'SPLIT_INCOMPLETE')
  requireRule(plan.orderIds.length === 1, 'SPLIT_LINKED')
}
