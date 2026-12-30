import { isDeepStrictEqual } from 'node:util'
import type { Command, KitchenConfig, WorkBody } from '@dinehalo/contracts'
import type { OrderId, PortionId } from '@dinehalo/domain-primitives'
import type { Offer, PriceSnapshot } from '@dinehalo/pricing'
import { newId, type Tx, type Schema } from '../../platform/schema.ts'
import { Rejected, requireRule } from '../../platform/errors.ts'
import { canApprove } from '../staff/index.ts'
import { components, readConfig, type KitchenComponent } from './config.ts'
import { routeKitchenBatch } from './routing.ts'
import { enqueueWork, stopProduction } from './jobs.ts'

type Work = Schema['kitchen_work']
type Change = Extract<Command, { kind: 'editPortion' | 'cancelPortion' }>
type Line = Awaited<ReturnType<typeof linesFor>>[number]

function linesFor(tx: Tx, c: Extract<Command, { kind: 'send' | 'firePortion' }> | Change) {
  const change = c.kind === 'editPortion' || c.kind === 'cancelPortion'
  const q = tx
    .selectFrom('tasks as t')
    .innerJoin('portions as p', 'p.id', 't.portion_id')
    .innerJoin('kitchen_batches as b', 'b.command_id', 't.command_id')
    .leftJoin('task_service as s', 's.task_id', 't.id')
    .leftJoin('kitchen_tickets as k', (join) =>
      join.onRef('k.task_id', '=', 't.id').on('k.command_id', '=', c.commandId),
    )
    .leftJoin('ticket_service as d', 'd.command_id', 'k.command_id')
    .select([
      't.id',
      't.order_id',
      't.portion_id',
      't.created',
      'p.snapshot',
      'p.original_offer',
      'p.seat_no',
      'b.batch_no',
      's.table_id',
      'd.table_id as changeTable',
      'k.kind',
      'k.reason',
    ])
    .where('t.order_id', '=', c.orderId as OrderId)
  return (
    change ? q.where('k.command_id', '=', c.commandId) : q.where('t.command_id', '=', c.commandId)
  ).execute()
}

function preparation(item: KitchenComponent) {
  const { productId, zh, en, spec, note, options, modifiers } = item
  return { productId, zh, en, spec, note, options, modifiers }
}

function matches(body: WorkBody, item: KitchenComponent) {
  const content = preparation(item)
  return (Object.keys(content) as (keyof typeof content)[]).every((key) =>
    isDeepStrictEqual(content[key], body[key]),
  )
}

function missing(items: KitchenComponent[]) {
  throw new Rejected(
    'KITCHEN_ROUTE',
    undefined,
    items.map((i) => [i.productId, i.portionId, i.componentId].join(' / ')).join(', '),
  )
}

async function approve(tx: Tx, c: Change, changed: Work[]) {
  if (!changed.length) return
  const paid = await tx
    .selectFrom('paid_lines')
    .select('bill_id')
    .where('portion_id', '=', c.portionId as PortionId)
    .executeTakeFirst()
  requireRule(!paid, 'PAID_LOCK')
  const by = c.approvedBy ?? c.actor
  if (by && (await canApprove(tx, c.actor, by))) return by
  requireRule(
    changed.every((w) => w.progress === 'pending'),
    'APPROVAL_REQUIRED',
  )
}

async function revise(tx: Tx, prior: Work, body: WorkBody, active: boolean, now: number) {
  const row: Work = {
    ...prior,
    version: prior.version + 1,
    active: Number(active),
    notice: active ? 'change' : 'void',
    ack: 0,
    checked: 0,
    previous: prior.body,
    body: JSON.stringify(body),
  }
  await stopProduction(tx, prior.id)
  await tx.updateTable('kitchen_work').set(row).where('id', '=', prior.id).execute()
  await enqueueWork(tx, row, 'change', now)
}

// An approved retained family dish keeps its original clock and evidence; no new production ticket.
async function retain(tx: Tx, line: Line, item: KitchenComponent, original: string) {
  const prior = await tx
    .selectFrom('kitchen_work')
    .selectAll()
    .where('portion_id', '=', original as PortionId)
    .where('component', '=', item.componentId)
    .where('progress', '=', 'completed')
    .where('notice', 'is', null)
    .where('active', '=', 0)
    .executeTakeFirst()
  requireRule(prior, 'NOT_UNPREPARED')
  const body: WorkBody = JSON.parse(prior.body)
  requireRule(isDeepStrictEqual(body.options, item.options), 'WHOLE_SET')
  await tx
    .insertInto('kitchen_work')
    .values({
      ...prior,
      id: newId(),
      task_id: line.id,
      portion_id: line.portion_id,
      version: 1,
      active: 1,
      checked: 0,
      previous: prior.body,
      body: JSON.stringify({
        ...body,
        batchNo: line.batch_no,
        seat: line.seat_no,
        tableId: line.table_id,
      }),
    })
    .execute()
}

export async function syncKitchen(tx: Tx, c: Command, at: string) {
  if (
    c.kind !== 'send' &&
    c.kind !== 'firePortion' &&
    c.kind !== 'cancelPortion' &&
    c.kind !== 'editPortion'
  )
    return
  const lines = await linesFor(tx, c)
  if (!lines.length) return
  const now = Date.parse(at)
  const { config, version } = await readConfig(tx)
  const stations = new Map(config.stations.map((s) => [s.id, s]))
  const printers = new Map(config.printers.map((p) => [p.id, p]))
  const quick = await tx
    .selectFrom('quick_sessions as q')
    .innerJoin('orders as o', 'o.session_id', 'q.session_id')
    .leftJoin('pickups as p', 'p.order_id', 'o.id')
    .select(['q.pickup', 'q.mode', 'p.due'])
    .where('o.id', '=', c.orderId as OrderId)
    .executeTakeFirst()
  const service = quick?.due ? 'pickup' : (quick?.mode ?? 'table')
  for (const line of lines) {
    const original = line.kind
      ? await tx
          .selectFrom('kitchen_work')
          .selectAll()
          .where('task_id', '=', line.id)
          .where('active', '=', 1)
          .execute()
      : []
    // Upgraded M5 tasks never acquired an authoritative M6 route.
    if (line.kind && !original.length) continue
    const snapshot: PriceSnapshot = JSON.parse(line.snapshot)
    const offer: Offer | null = line.original_offer ? JSON.parse(line.original_offer) : null
    const items = line.kind === 'void' ? [] : components(snapshot, offer, line.portion_id)
    const changed = items.filter((item) => {
      const prior = original.find((w) => w.component === item.componentId)
      return !prior || !matches(JSON.parse(prior.body), item)
    })
    const targets = routeKitchenBatch(service, changed, config.rules, stations)
    if (!targets.ok) return missing(targets.issues.map((issue) => issue.item))
    let approvedBy: string | undefined
    if (c.kind === 'editPortion' || c.kind === 'cancelPortion') {
      const affected = original.filter(
        (w) =>
          !items.some((item) => w.component === item.componentId) ||
          changed.some((item) => item.componentId === w.component),
      )
      approvedBy = await approve(tx, c, affected)
      for (const prior of affected) {
        const target = targets.routes.find((r) => r.item.componentId === prior.component)
        if (target?.station === prior.station) continue
        if (
          c.kind === 'cancelPortion' &&
          c.swap &&
          c.kitchen?.[Number(prior.component.slice(4)) - 1] === 'keep'
        ) {
          requireRule(prior.progress === 'completed' && !prior.notice, 'NOT_UNPREPARED')
          await stopProduction(tx, prior.id)
          await tx
            .updateTable('kitchen_work')
            .set({ active: 0, version: prior.version + 1, checked: 0 })
            .where('id', '=', prior.id)
            .execute()
          continue
        }
        const body: WorkBody = JSON.parse(prior.body)
        if (approvedBy) body.approvedBy = approvedBy
        else delete body.approvedBy
        await revise(
          tx,
          prior,
          { ...body, reason: line.reason, tableId: line.changeTable ?? body.tableId },
          false,
          now,
        )
      }
    }
    for (const route of targets.routes) {
      const { item, station, ruleIds } = route
      const prior = original.find((w) => w.component === item.componentId)
      if (
        !line.kind &&
        snapshot.replaces &&
        snapshot.keep?.includes(Number(item.componentId.slice(4)))
      ) {
        await retain(tx, line, item, snapshot.replaces)
        continue
      }
      const tableId = line.changeTable ?? line.table_id
      const fields = {
        ...preparation(item),
        reason: line.reason,
        seat: line.seat_no,
        tableId,
        ...(approvedBy ? { approvedBy } : {}),
      }
      if (prior && prior.station === station) {
        const frozen: WorkBody = JSON.parse(prior.body)
        delete frozen.approvedBy
        await revise(tx, prior, { ...frozen, ...fields }, true, now)
        continue
      }
      const match = stations.get(station)!
      const devices: KitchenConfig['printers'] = []
      for (const id of route.printers) {
        const device = printers.get(id)
        if (!device) return missing([item])
        devices.push(device)
      }
      const body: WorkBody = {
        ...fields,
        code: snapshot.code,
        batchNo: line.batch_no,
        pickup: quick?.pickup ?? null,
        mode: match.mode,
        warningMinutes: match.warningMinutes,
        overdueMinutes: match.overdueMinutes,
        printers: devices,
        configVersion: version,
        ruleIds,
      }
      const row: Work = {
        id: newId(),
        task_id: line.id,
        order_id: line.order_id,
        portion_id: line.portion_id,
        component: item.componentId,
        station,
        version: 1,
        progress: route.display ? 'pending' : 'unknown',
        active: 1,
        notice: line.kind ? 'change' : null,
        ack: 0,
        checked: 0,
        fired: prior?.fired ?? Date.parse(line.created),
        body: JSON.stringify(body),
        previous: prior?.body ?? null,
      }
      await tx.insertInto('kitchen_work').values(row).execute()
      await enqueueWork(tx, row, line.kind ? 'change' : 'production', now)
    }
  }
}
