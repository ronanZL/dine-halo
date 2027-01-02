import type { Command, KitchenRequest, PackBoard, WorkView } from '@dinehalo/contracts'
import type { OrderId } from '@dinehalo/domain-primitives'
import type { PriceSnapshot } from '@dinehalo/pricing'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { locations } from '../dining/index.ts'
import type { Operator } from './actions.ts'
import { workBoard } from './board.ts'
import { components, readConfig } from './config.ts'

function orders(tx: Tx) {
  return tx
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .innerJoin('days as d', 'd.id', 's.day_id')
    .leftJoin('quick_sessions as q', 'q.session_id', 's.id')
    .leftJoin('pickups as p', 'p.order_id', 'o.id')
    .leftJoin('kitchen_handoffs as h', 'h.order_id', 'o.id')
    .where('o.status', 'in', ['sent', 'paid'])
    .where('p.collected', 'is', null)
    .where('h.at', 'is', null)
    .where((eb) => eb.or([eb('d.closed', 'is', null), eb('q.mode', '=', 'toGo')]))
}

type Part = Pick<WorkView, 'portionId' | 'component' | 'active' | 'checked' | 'progress' | 'notice'>

// Count only missing components and portions. Visible incomplete items stay actionable on the board.
async function readiness(tx: Tx, ids: OrderId[], byOrder: Map<string, Part[]>) {
  const portions = await tx
    .selectFrom('items as i')
    .innerJoin('portions as p', 'p.item_id', 'i.id')
    .leftJoin('tasks as t', 't.portion_id', 'p.id')
    .leftJoin('kitchen_legacy as l', 'l.task_id', 't.id')
    .select(['i.order_id', 'p.id', 'p.status', 'p.snapshot', 'l.reviewed_at'])
    .where('i.order_id', 'in', ids)
    .where('p.status', '!=', 'cancelled')
    .execute()
  const swaps = await tx
    .selectFrom('swaps')
    .select('order_id')
    .where('order_id', 'in', ids)
    .where('replacement', 'is', null)
    .execute()
  const pending = Map.groupBy(swaps, (s) => s.order_id)
  const groups = Map.groupBy(portions, (p) => p.order_id)
  return ids.map((id) => {
    const items = byOrder.get(id) ?? []
    const active = Map.groupBy(
      items.filter((w) => w.active),
      (w) => w.portionId,
    )
    const lines = groups.get(id) ?? []
    const unsent = !lines.length || lines.some((p) => p.status !== 'sent')
    const waiting = pending.get(id)?.length ?? 0
    let missing = waiting
    for (const p of lines) {
      if (p.status !== 'sent') {
        missing++
        continue
      }
      const parts = active.get(p.id)
      if (!parts && p.reviewed_at !== null) continue
      const expected = components(JSON.parse(p.snapshot) as PriceSnapshot, null, p.id)
      missing += expected.filter((e) => !parts?.some((w) => w.component === e.componentId)).length
    }
    const cooked =
      !!lines.length &&
      !missing &&
      items.every((w) => !w.notice && w.active && w.progress === 'completed')
    const packed = cooked && items.every((w) => w.checked)
    return { missing, eligible: packed, cooked, unsent, waiting }
  })
}

async function packRequired(tx: Tx) {
  return (await readConfig(tx)).config.requirePackCheck !== false
}

function readyNow(state: { eligible: boolean; cooked: boolean }, required: boolean) {
  return required ? state.eligible : state.cooked
}

export async function packBoard(tx: Tx, person: Operator): Promise<PackBoard> {
  requireRule(['expo', 'owner', 'manager', 'cashier'].includes(person.role), 'FORBIDDEN')
  const rows = await orders(tx)
    .leftJoin(locations(tx), 'a.session_id', 's.id')
    .select(['o.id', 'o.status', 'o.version', 'q.pickup', 'q.mode', 'a.table_id', 'p.ready'])
    .orderBy('o.created')
    .orderBy('o.id')
    .execute()
  if (!rows.length) return { ok: true, orders: [] }
  const board = await workBoard(tx, { action: 'board' }, person, Date.now())
  const items = Map.groupBy(board.items, (w) => w.orderId)
  const states = await readiness(
    tx,
    rows.map((o) => o.id),
    items,
  )
  const required = await packRequired(tx)
  return {
    ok: true,
    orders: rows.map((o, index) => ({
      orderId: o.id,
      version: o.version,
      tableId: o.table_id,
      pickup: o.pickup,
      mode: o.mode ?? 'table',
      paid: o.status === 'paid',
      ready: !!o.ready,
      eligible: readyNow(states[index]!, required),
      missing: states[index]!.missing,
      items: items.get(o.id) ?? [],
    })),
  }
}

export async function packItem(
  tx: Tx,
  input: Extract<KitchenRequest, { action: 'pack' }>,
  person: Operator,
  at: number,
): Promise<void> {
  void at // The enclosing kitchen action timestamps the audit entry.
  requireRule(['expo', 'manager', 'owner'].includes(person.role), 'FORBIDDEN')
  const w = await orders(tx)
    .innerJoin('kitchen_work as w', 'w.order_id', 'o.id')
    .select(['w.order_id', 'w.active', 'w.progress', 'w.notice', 'w.checked', 'w.version'])
    .where('w.id', '=', input.workId)
    .executeTakeFirst()
  requireRule(w, 'INVALID_STATE')
  requireRule(w.version === input.version, 'VERSION_CONFLICT')
  requireRule(
    w.active && !w.notice && w.progress === 'completed' && !!w.checked !== input.checked,
    'INVALID_STATE',
  )
  const updated = await tx
    .updateTable('kitchen_work')
    .set({ checked: Number(input.checked), version: w.version + 1 })
    .where('id', '=', input.workId)
    .where('version', '=', w.version)
    .executeTakeFirst()
  requireRule(updated.numUpdatedRows === 1n, 'VERSION_CONFLICT')
  if (!input.checked)
    await tx.updateTable('pickups').set({ ready: null }).where('order_id', '=', w.order_id).execute()
}

export async function packOrder(
  tx: Tx,
  input: Extract<KitchenRequest, { action: 'packOrder' }>,
  person: Operator,
  at: number,
): Promise<void> {
  void at
  requireRule(['expo', 'manager', 'owner'].includes(person.role), 'FORBIDDEN')
  const order = await orders(tx)
    .select(['o.id', 'o.version'])
    .where('o.id', '=', input.orderId as OrderId)
    .where('q.mode', '=', 'toGo')
    .executeTakeFirst()
  requireRule(order, 'INVALID_STATE')
  requireRule(order.version === input.version, 'VERSION_CONFLICT')
  const rows = await tx
    .selectFrom('kitchen_work')
    .select([
      'id',
      'component',
      'portion_id as portionId',
      'active',
      'checked',
      'progress',
      'notice',
      'version',
    ])
    .where('order_id', '=', order.id)
    .where((eb) => eb.or([eb('active', '=', 1), eb('notice', 'is not', null)]))
    .execute()
  const parts = rows.map((w) => ({ ...w, active: !!w.active, checked: !!w.checked }))
  const [state] = await readiness(tx, [order.id as OrderId], new Map([[order.id, parts]]))
  requireRule(state && !state.unsent, 'UNSENT')
  requireRule(state && !state.waiting, 'WHOLE_SET')
  requireRule(state?.cooked, 'PICKUP_BLOCKED')
  const pending = rows.filter((w) => w.active && !w.checked)
  requireRule(pending.length, 'INVALID_STATE')
  for (const w of pending) {
    const updated = await tx
      .updateTable('kitchen_work')
      .set({ checked: 1, version: w.version + 1 })
      .where('id', '=', w.id)
      .where('version', '=', w.version)
      .executeTakeFirst()
    requireRule(updated.numUpdatedRows === 1n, 'VERSION_CONFLICT')
  }
}

export async function guardPickup(tx: Tx, c: Command, at: number): Promise<void> {
  if (c.kind !== 'pickup' || c.step === 'undo') return
  const id = c.orderId as OrderId
  const order = await orders(tx)
    .select(['o.version', 'p.ready'])
    .where('o.id', '=', id)
    .where('q.mode', '=', 'toGo')
    .executeTakeFirst()
  requireRule(order, 'PICKUP_BLOCKED')
  requireRule(order.version === c.version, 'VERSION_CONFLICT')
  const rows = await tx
    .selectFrom('kitchen_work')
    .select(['component', 'portion_id as portionId', 'active', 'checked', 'progress', 'notice'])
    .where('order_id', '=', id)
    .where((eb) => eb.or([eb('active', '=', 1), eb('notice', 'is not', null)]))
    .execute()
  const parts = rows.map((w) => ({ ...w, active: !!w.active, checked: !!w.checked }))
  const [state] = await readiness(tx, [id], new Map([[id, parts]]))
  requireRule(state && !state.unsent, 'UNSENT')
  requireRule(state && !state.waiting, 'WHOLE_SET')
  const required = await packRequired(tx)
  requireRule(
    state && (c.step === 'collect' && order.ready ? state.cooked : readyNow(state, required)),
    'PICKUP_BLOCKED',
  )
  // The existing pickup command validates payment and performs delivery in this same transaction.
  if (c.step === 'collect')
    await tx
      .insertInto('kitchen_handoffs')
      .values({ order_id: id, actor: c.actor ?? 'Demo Lin', device: c.terminal, at })
      .execute()
}
