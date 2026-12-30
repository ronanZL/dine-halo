import type { KitchenRequest, WorkBoard, WorkBody, WorkView } from '@dinehalo/contracts'
import { newId, type Schema, type Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { locations } from '../dining/index.ts'
import type { Operator } from './actions.ts'
import { groupKitchenItems, kitchenAlert } from './display.ts'
import { enqueueWork, stopProduction } from './jobs.ts'

type Board = Extract<KitchenRequest, { action: 'board' }>
type Update = Extract<KitchenRequest, { action: 'work' }>
type Work = Schema['kitchen_work']

function workRows(tx: Tx) {
  return tx
    .selectFrom('kitchen_work as w')
    .innerJoin('orders as o', 'o.id', 'w.order_id')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .innerJoin('days as d', 'd.id', 's.day_id')
    .leftJoin('quick_sessions as q', 'q.session_id', 's.id')
    .leftJoin('pickups as p', 'p.order_id', 'o.id')
    .leftJoin('kitchen_handoffs as h', 'h.order_id', 'o.id')
    .leftJoin(locations(tx), 'a.session_id', 's.id')
    .selectAll('w')
    .select(['d.closed', 'a.table_id', 'q.mode', 'p.collected', 'h.at as handedOff'])
}
function visible(body: string): WorkView['body'] {
  const display = JSON.parse(body) as Partial<WorkBody>
  delete display.printers
  delete display.ruleIds
  delete display.approvedBy
  return display as WorkView['body']
}
function scoped(person: Operator, station: string) {
  requireRule(person.role !== 'kitchen' || person.stations.includes(station), 'FORBIDDEN')
}
export async function workBoard(
  tx: Tx,
  input: Board,
  person: Operator,
  now: number,
): Promise<WorkBoard> {
  if (input.station) scoped(person, input.station)
  let query = workRows(tx)
    .where('p.collected', 'is', null)
    .where('h.at', 'is', null)
    .where((eb) => eb.or([eb('w.active', '=', 1), eb('w.notice', 'is not', null)]))
    .where((eb) =>
      eb.or([eb('d.closed', 'is', null), eb('q.mode', '=', 'toGo'), eb('w.notice', 'is not', null)]),
    )
  if (person.role === 'kitchen') {
    if (!person.stations.length) return { ok: true, items: [], groups: [], now }
    query = query.where('w.station', 'in', person.stations)
  }
  if (input.station) query = query.where('w.station', '=', input.station)
  const rows = await query.orderBy('w.fired').orderBy('w.order_id').orderBy('w.id').execute()
  const items: WorkView[] = []
  const summaries = []
  for (const row of rows) {
    const body = visible(row.body)
    const progress = row.progress === 'stopped' ? 'completed' : row.progress
    const clock = { firedAtMs: row.fired, progress } as const
    const alert = row.active ? kitchenAlert(clock, now, body) : 'none'
    items.push({
      id: row.id,
      taskId: row.task_id,
      orderId: row.order_id,
      portionId: row.portion_id,
      component: row.component,
      station: row.station,
      version: row.version,
      progress: row.progress,
      active: !!row.active,
      notice: row.notice,
      ack: !!row.ack,
      checked: !!row.checked,
      fired: row.fired,
      body,
      previous: row.previous ? visible(row.previous) : null,
      currentTable: row.table_id,
      alert,
      delivered: false,
    })
    summaries.push({
      ...clock,
      id: row.id,
      orderId: row.order_id,
      portionId: row.portion_id,
      componentId: row.component,
      station: row.station,
      productId: body.productId,
      spec: body.spec,
      options: body.options,
      preferences: row.notice ? [...body.modifiers, row.id] : body.modifiers,
      note: body.note,
    })
  }
  const groups = groupKitchenItems(summaries, input).map((group) => group.map((item) => item.id))
  return { ok: true, items, groups, now }
}

async function invalidateReady(tx: Tx, row: Work) {
  await tx
    .updateTable('pickups')
    .set({ ready: null })
    .where('order_id', '=', row.order_id)
    .where('collected', 'is', null)
    .where('ready', 'is not', null)
    .execute()
}

async function remake(tx: Tx, prior: Work, body: WorkBody, loss: string, now: number) {
  const row: Work = {
    id: newId(),
    order_id: prior.order_id,
    task_id: prior.task_id,
    portion_id: prior.portion_id,
    component: prior.component,
    station: prior.station,
    active: 1,
    version: 1,
    progress: body.mode === 'paper' ? 'unknown' : 'pending',
    checked: 0,
    notice: null,
    ack: 0,
    fired: now,
    previous: prior.body,
    body: JSON.stringify({ ...body, remakeOf: prior.id, loss }),
  }
  await tx.insertInto('kitchen_work').values(row).execute()
  await enqueueWork(tx, row, 'production', now)
}

export async function changeWork(tx: Tx, input: Update, person: Operator, now: number): Promise<void> {
  const { step, workId, version } = input
  const row = await workRows(tx).where('w.id', '=', workId).executeTakeFirst()
  requireRule(row, 'NOT_FOUND')
  scoped(person, row.station)
  const body: WorkBody = JSON.parse(row.body)
  const paper = body.mode === 'paper'
  const proxy = person.role === 'cashier' && paper && step !== 'start' && step !== 'remake'
  requireRule(
    proxy || person.role === 'owner' || person.role === 'manager' || person.role === 'kitchen',
    'FORBIDDEN',
  )
  requireRule(row.version === version, 'VERSION_CONFLICT')
  requireRule(!row.collected && row.handedOff === null, 'INVALID_STATE')
  requireRule(!row.closed || row.mode === 'toGo' || (row.notice && step !== 'recall'), 'INVALID_STATE')
  const next: Partial<Work> = { version: version + 1, checked: 0 }
  if (step === 'ack') {
    requireRule(row.notice && !row.ack, 'INVALID_STATE')
    next.ack = 1
  } else if (step === 'continue' || step === 'stop' || step === 'remake') {
    requireRule(row.notice && row.ack, 'INVALID_STATE')
    next.notice = null
    if (step === 'stop') {
      requireRule(!row.active && row.notice === 'void', 'INVALID_STATE')
      next.progress = 'stopped'
    } else {
      requireRule(row.active && row.notice === 'change', 'INVALID_STATE')
      // A transferred component must not restart while its original station is still making it.
      const pending = await tx
        .selectFrom('kitchen_work')
        .select('id')
        .where('task_id', '=', row.task_id)
        .where('component', '=', row.component)
        .where('notice', '=', 'void')
        .executeTakeFirst()
      requireRule(!pending, 'INVALID_STATE')
      if (step === 'remake') {
        requireRule(body.approvedBy, 'APPROVAL_REQUIRED')
        requireRule(input.reason?.trim(), 'REASON_REQUIRED')
        next.progress = 'stopped'
        next.active = 0
      } else next.progress = paper ? 'unknown' : 'started'
    }
  } else {
    requireRule(row.active && !row.notice && row.progress !== 'stopped', 'INVALID_STATE')
    if (step === 'recall') {
      requireRule(row.progress === 'completed', 'INVALID_STATE')
      next.progress = paper ? 'unknown' : 'started'
    } else if (step === 'start') {
      requireRule(row.progress === 'pending' || row.progress === 'unknown', 'INVALID_STATE')
      next.progress = 'started'
    } else {
      requireRule(step === 'complete' && row.progress !== 'completed', 'INVALID_STATE')
      next.progress = 'completed'
    }
  }
  const update = await tx
    .updateTable('kitchen_work')
    .set(next)
    .where('id', '=', row.id)
    .where('version', '=', version)
    .executeTakeFirst()
  requireRule(update.numUpdatedRows === 1n, 'VERSION_CONFLICT')
  await stopProduction(tx, row.id)
  if (step === 'recall' || step === 'remake' || step === 'continue') await invalidateReady(tx, row)
  if (step === 'remake') await remake(tx, row, body, input.reason!.trim(), now)
}
