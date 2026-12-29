export { locations } from './location.ts'
export { watchEarlierOrders } from './service.ts'
export { manageGroups, groupViews } from './groups.ts'
import { locations, requireGroups, membersOf, endGroup } from './location.ts'
export { readService, configureService, moveTable, handoff, checkAssistance } from './service.ts'
import type { Command, QuickMode } from '@dinehalo/contracts'
import { vacantTable } from './service.ts'
import type { BusinessDayId, DiningSessionId } from '@dinehalo/domain-primitives'
import { newId, type Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
export async function seat(
  tx: Tx,
  dayId: BusinessDayId,
  tableId: string,
  at: string,
  guests: number,
  server: string,
) {
  const table = await vacantTable(tx, tableId)
  const id = newId<DiningSessionId>()
  await tx.insertInto('sessions').values({ id, day_id: dayId, started: at, completed: null }).execute()
  await tx
    .insertInto('assignments')
    .values({ session_id: id, table_id: table.id, assigned: at, released: null })
    .execute()
  await tx
    .insertInto('dining_sessions')
    .values({
      session_id: id,
      version: 1,
      guests,
      present: guests,
      server,
      settled_at: null,
    })
    .execute()
  await tx.insertInto('service_origins').values({ session_id: id, server }).execute()
  return id
}
export async function counter(tx: Tx, dayId: BusinessDayId, mode: QuickMode, at: string) {
  const id = newId<DiningSessionId>()
  const last = await tx
    .selectFrom('quick_sessions')
    .select('pickup')
    .where('day_id', '=', dayId)
    .orderBy('pickup', 'desc')
    .limit(1)
    .executeTakeFirst()
  const pickup = (last?.pickup ?? 0) + 1
  await tx.insertInto('sessions').values({ id, day_id: dayId, started: at, completed: null }).execute()
  await tx.insertInto('quick_sessions').values({ session_id: id, day_id: dayId, mode, pickup }).execute()
  return { id, pickup }
}
async function finish(tx: Tx, sessionId: DiningSessionId, at: string, grouped = false) {
  await tx
    .updateTable('sessions')
    .set({ completed: at })
    .where('id', '=', sessionId)
    .where('completed', 'is', null)
    .returning('id')
    .executeTakeFirstOrThrow()
  if (
    await tx
      .selectFrom('quick_sessions')
      .select('pickup')
      .where('session_id', '=', sessionId)
      .executeTakeFirst()
  )
    return
  await tx
    .updateTable('dining_sessions')
    .set((eb) => ({
      present: eb.case().when('guests', 'is', null).then(null).else(0).end(),
      version: eb('version', '+', 1),
    }))
    .where('session_id', '=', sessionId)
    .returning('session_id')
    .executeTakeFirstOrThrow()
  const release = await tx
    .updateTable('assignments')
    .set({ released: at })
    .where('session_id', '=', sessionId)
    .where('released', 'is', null)
    .returning('table_id')
    .executeTakeFirst()
  requireRule(release || grouped, 'INVALID_STATE')
}

type Request<K extends Command['kind']> = Extract<Command, { kind: K }>
export async function clearMode(tx: Tx, c: Request<'clearMode'>) {
  const policy = await tx.selectFrom('dining_policy').selectAll().executeTakeFirstOrThrow()
  requireRule(policy.version === c.version, 'VERSION_CONFLICT')
  await tx
    .updateTable('dining_policy')
    .set({ mode: c.mode, version: c.version + 1 })
    .where('id', '=', 1)
    .execute()
  return { entityId: 'pine', version: c.version + 1, orderTransition: policy.mode + ' -> ' + c.mode }
}

export async function afterOrder(tx: Tx, id: DiningSessionId, at: string, paid: boolean) {
  const row = await tx
    .selectFrom('dining_sessions as d')
    .innerJoin(locations(tx), 'a.session_id', 'd.session_id')
    .select(['d.version', 'a.table_id as tableId', 'd.session_id as sessionId'])
    .where('d.session_id', '=', id)
    .executeTakeFirst()
  const diningChange = row
    ? { sessionId: row.sessionId, tableId: row.tableId, sessionVersion: row.version + 1 }
    : undefined
  if (
    row &&
    (await tx
      .selectFrom('orders')
      .select('id')
      .where('session_id', '=', id)
      .where('status', 'in', ['draft', 'sent'])
      .executeTakeFirst())
  ) {
    await tx
      .updateTable('dining_sessions')
      .set({ version: row.version + 1 })
      .where('session_id', '=', id)
      .execute()
    return { transition: ', visit remains open', diningChange }
  }
  const group = await membersOf(tx, id)
  if (group && row) {
    const orders = await tx
      .selectFrom('orders')
      .select('status')
      .where('session_id', 'in', group.ids)
      .execute()
    const done = orders.every((o) => o.status === 'paid' || o.status === 'cancelled')
    const auto =
      (await tx.selectFrom('dining_policy').select('mode').executeTakeFirstOrThrow()).mode === 'auto'
    if (done && (auto || !orders.some((o) => o.status === 'paid'))) {
      for (const member of group.ids) await finish(tx, member, at, true)
      await endGroup(tx, group.id, at)
      return {
        transition: ', group -> free',
        diningChange: { ...diningChange, groupId: group.id, members: group.ids },
      }
    }
    await tx
      .updateTable('dining_sessions')
      .set({ settled_at: at, version: row.version + 1 })
      .where('session_id', '=', id)
      .execute()
    return {
      transition: done ? ', group -> settled' : ', member -> settled',
      diningChange: { ...diningChange, groupId: group.id },
    }
  }
  if (row) {
    // An abandoned continuation returns to waiting even if policy changed meanwhile.
    const wait = paid
      ? (await tx.selectFrom('dining_policy').select('mode').executeTakeFirstOrThrow()).mode === 'manual'
      : !!(await tx
          .selectFrom('orders')
          .select('id')
          .where('session_id', '=', id)
          .where('status', '=', 'paid')
          .executeTakeFirst())
    if (wait) {
      await tx
        .updateTable('dining_sessions')
        .set({ settled_at: at, version: row.version + 1 })
        .where('session_id', '=', id)
        .execute()
      return { transition: ', occupied -> settled', diningChange }
    }
  }
  await finish(tx, id, at)
  return { transition: row ? ', occupied -> free' : '', diningChange }
}

async function active(tx: Tx, day: BusinessDayId, target: { sessionId: string; version: number }) {
  const row = await tx
    .selectFrom('dining_sessions as d')
    .innerJoin('sessions as s', 's.id', 'd.session_id')
    .innerJoin(locations(tx), 'a.session_id', 's.id')
    .selectAll('d')
    .select('a.table_id')
    .where('s.day_id', '=', day)
    .where('s.completed', 'is', null)
    .where('s.id', '=', target.sessionId as DiningSessionId)
    .executeTakeFirst()
  requireRule(row && row.version === target.version, 'VERSION_CONFLICT')
  return row
}

export async function guests(tx: Tx, day: BusinessDayId, c: Request<'guests'>) {
  const row = await active(tx, day, c)
  const before = { guests: row.guests, present: row.present }
  let guests = c.count,
    present = c.count
  if (row.guests === null || row.present === null) requireRule(c.action === 'correct', 'INVALID')
  else {
    guests = c.action === 'correct' ? c.count : row.guests + (c.action === 'add' ? c.count : 0)
    present = row.present + (c.action === 'leave' ? -c.count : guests - row.guests)
  }
  requireRule(present >= 0 && guests <= 2147483647, 'INVALID')
  await tx
    .updateTable('dining_sessions')
    .set({ guests, present, version: c.version + 1 })
    .where('session_id', '=', row.session_id)
    .execute()
  return {
    entityId: row.session_id,
    sessionVersion: c.version + 1,
    orderTransition: c.action,
    diningChange: { before, after: { guests, present }, tableId: row.table_id },
  }
}

async function waiting(tx: Tx, day: BusinessDayId, target: { sessionId: string; version: number }) {
  const row = await active(tx, day, target)
  requireRule(row.settled_at, 'INVALID_STATE')
  const orders = await tx
    .selectFrom('orders')
    .select('status')
    .where('session_id', '=', row.session_id)
    .execute()
  requireRule(
    orders.length > 0 && orders.every((o) => o.status === 'paid' || o.status === 'cancelled'),
    'INVALID_STATE',
  )
  return row
}

export async function resume(tx: Tx, day: BusinessDayId, c: Request<'continueDining'>) {
  const row = await waiting(tx, day, c)
  await tx
    .updateTable('dining_sessions')
    .set({ settled_at: null, version: c.version + 1 })
    .where('session_id', '=', row.session_id)
    .execute()
  return row.session_id
}

export async function clearTables(tx: Tx, day: BusinessDayId, c: Request<'clearTables'>, at: string) {
  requireRule(new Set(c.targets.map((t) => t.sessionId)).size === c.targets.length, 'INVALID')
  const groups = await requireGroups(tx, c.targets)
  const cleared = []
  for (const t of c.targets) {
    const row = await waiting(tx, day, t)
    cleared.push({ sessionId: row.session_id, tableId: row.table_id, version: row.version + 1 })
  }
  for (const t of cleared) await finish(tx, t.sessionId, at, groups.size > 0)
  for (const id of groups) await endGroup(tx, id, at)
  return { entityId: cleared[0]!.sessionId, cleared, orderTransition: 'settled -> free' }
}
