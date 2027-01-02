import type {
  KitchenProgressItem,
  KitchenProgressOrder,
  KitchenProgressTicket,
} from '@dinehalo/contracts'
import type { PriceSnapshot } from '@dinehalo/pricing'
import { sql } from 'kysely'
import type { Tx } from '../../platform/schema.ts'
import { locations } from '../dining/index.ts'

function choices(snapshot: PriceSnapshot) {
  return snapshot.choices.map((choice) => choice.zh || choice.en).filter(Boolean)
}
function dish(snapshot: PriceSnapshot) {
  return { zh: snapshot.zh, en: snapshot.en, spec: snapshot.spec ?? '', note: snapshot.note ?? '' }
}

export async function progressBoard(tx: Tx): Promise<KitchenProgressOrder[]> {
  const open = await tx
    .selectFrom('days')
    .innerJoin('day_context', 'day_context.day_id', 'days.id')
    .select(['days.id', 'day_context.zone'])
    .where('days.closed', 'is', null)
    .executeTakeFirst()
  const latest = await tx
    .selectFrom('days')
    .select('id')
    .orderBy(sql`days.rowid`, 'desc')
    .executeTakeFirst()
  const dayId = open?.id ?? latest?.id
  const store = await tx.selectFrom('stores').select('zone').executeTakeFirstOrThrow()
  const rows = await tx
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .innerJoin('days as d', 'd.id', 's.day_id')
    .innerJoin('day_context as z', 'z.day_id', 'd.id')
    .leftJoin('quick_sessions as q', 'q.session_id', 's.id')
    .leftJoin('pickups as p', 'p.order_id', 'o.id')
    .leftJoin('kitchen_handoffs as h', 'h.order_id', 'o.id')
    .leftJoin(locations(tx), 'a.session_id', 's.id')
    .select([
      'o.id',
      'o.status',
      's.day_id as dayId',
      'd.closed',
      'z.zone',
      'q.mode',
      'q.pickup',
      'p.source',
      'p.due',
      'p.queued',
      'p.ready',
      'p.collected',
      'h.at as handedOff',
      'a.table_id as tableId',
    ])
    .where('o.status', 'in', ['sent', 'paid', 'cancelled'])
    .where((eb) =>
      eb.or([
        eb('d.closed', 'is', null),
        eb.and([eb('q.mode', '=', 'toGo'), eb('p.collected', 'is', null)]),
        ...(dayId ? [eb('d.id', '=', dayId)] : []),
      ]),
    )
    .execute()
  if (!rows.length) return []
  const ids = rows.map((row) => row.id)
  const portions = await tx
    .selectFrom('portions as p')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .select(['p.id', 'i.order_id as orderId'])
    .where('i.order_id', 'in', ids)
    .orderBy(sql`p.rowid`)
    .execute()
  const portionNo = new Map<string, number>()
  for (const [orderId, lines] of Map.groupBy(portions, (p) => p.orderId)) {
    void orderId
    lines.forEach((line, index) => portionNo.set(line.id, index + 1))
  }
  const tasks = await tx
    .selectFrom('tasks as t')
    .innerJoin('kitchen_batches as b', 'b.command_id', 't.command_id')
    .select([
      't.id',
      't.order_id as orderId',
      't.portion_id as portionId',
      't.created',
      't.snapshot',
      'b.batch_no as batchNo',
    ])
    .where('t.order_id', 'in', ids)
    .execute()
  const work = await tx
    .selectFrom('kitchen_work')
    .selectAll()
    .where('order_id', 'in', ids)
    .where((eb) => eb.or([eb('active', '=', 1), eb('notice', 'is not', null)]))
    .execute()
  const tickets = await tx
    .selectFrom('kitchen_tickets as k')
    .innerJoin('tasks as t', 't.id', 'k.task_id')
    .innerJoin('kitchen_batches as b', 'b.command_id', 't.command_id')
    .select([
      't.order_id as orderId',
      't.portion_id as portionId',
      'k.kind',
      'k.created',
      'k.original',
      'b.batch_no as batchNo',
    ])
    .where('t.order_id', 'in', ids)
    .execute()
  const workByTask = Map.groupBy(work, (row) => row.task_id)
  const itemsByOrder = new Map<string, KitchenProgressItem[]>()
  for (const task of tasks) {
    const snapshot = JSON.parse(task.snapshot) as PriceSnapshot
    const parts = workByTask.get(task.id) ?? []
    const mapped: KitchenProgressItem[] = parts.length
      ? parts.map((part) => {
          const body = JSON.parse(part.body) as PriceSnapshot & {
            zh?: string
            en?: string
            spec?: string
            note?: string
            options?: string[]
            modifiers?: string[]
          }
          return {
            id: part.id,
            portionId: task.portionId,
            portionNo: portionNo.get(task.portionId) ?? 0,
            batchNo: task.batchNo,
            station: part.station,
            zh: body.zh ?? snapshot.zh,
            en: body.en ?? snapshot.en,
            spec: body.spec ?? snapshot.spec ?? '',
            note: body.note ?? snapshot.note ?? '',
            choices: [...(body.options ?? []), ...(body.modifiers ?? [])].filter(Boolean),
            progress: part.progress,
            notice: part.notice,
            active: !!part.active,
            fired: new Date(part.fired).toISOString(),
          }
        })
      : [
          {
            id: task.id,
            portionId: task.portionId,
            portionNo: portionNo.get(task.portionId) ?? 0,
            batchNo: task.batchNo,
            station: snapshot.station ?? '',
            ...dish(snapshot),
            choices: choices(snapshot),
            progress: 'pending',
            notice: tickets.some(
              (ticket) => ticket.portionId === task.portionId && ticket.kind === 'void',
            )
              ? 'void'
              : tickets.some((ticket) => ticket.portionId === task.portionId && ticket.kind === 'change')
                ? 'change'
                : null,
            active: true,
            fired: task.created,
          },
        ]
    itemsByOrder.set(task.orderId, [...(itemsByOrder.get(task.orderId) ?? []), ...mapped])
  }
  const ticketsByOrder = Map.groupBy(tickets, (ticket) => ticket.orderId)
  return rows
    .filter((row) => (itemsByOrder.get(row.id) ?? []).length)
    .map((row) => {
      const items = (itemsByOrder.get(row.id) ?? []).sort(
        (a, b) => a.batchNo - b.batchNo || a.portionNo - b.portionNo || a.id.localeCompare(b.id),
      )
      const fired = items.map((item) => item.fired).sort()[0] ?? row.queued ?? ''
      const orderTickets: KitchenProgressTicket[] = (ticketsByOrder.get(row.id) ?? []).map((ticket) => {
        const snapshot = JSON.parse(ticket.original) as PriceSnapshot
        return {
          kind: ticket.kind,
          portionNo: portionNo.get(ticket.portionId) ?? 0,
          batchNo: ticket.batchNo,
          zh: snapshot.zh,
          en: snapshot.en,
          choices: choices(snapshot),
          created: ticket.created,
        }
      })
      return {
        orderId: row.id,
        tableId: row.tableId,
        pickup: row.pickup,
        mode: row.mode,
        source: row.source,
        due: row.due,
        queued: row.queued,
        zone: row.zone || store.zone,
        paid: row.status === 'paid',
        ready: !!row.ready,
        collected: !!row.collected || !!row.handedOff,
        when: row.due ?? row.queued ?? fired,
        items,
        tickets: orderTickets,
      }
    })
}
