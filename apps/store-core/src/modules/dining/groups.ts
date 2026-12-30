import { sql } from 'kysely'
import type { Command, DiningView, DiningGroup, OrderView } from '@dinehalo/contracts'
import type { BusinessDayId } from '@dinehalo/domain-primitives'
import { requireRule } from '../../platform/errors.ts'
import { newId, type Tx } from '../../platform/schema.ts'
import { checkAssignment } from '../staff/index.ts'
import { advance, review, vacantTable } from './service.ts'
import { endGroup } from './location.ts'

type GroupCommand = Extract<
  Command,
  { kind: 'mergeTables' | 'unmergeTables' | 'vacateTable' | 'clearVacancy' }
>
type Member = Awaited<ReturnType<typeof review>>

// Sharing a check or payment across original sessions prevents independent settlement.
async function blockers(tx: Tx, id: string) {
  const rows = await sql<{ reason: string }>`
 WITH members AS (SELECT session_id FROM group_members WHERE group_id=${id} AND ended IS NULL),
 bills AS (SELECT c.id,o.session_id FROM checks c JOIN orders o ON o.id=c.order_id),
 charges AS (
 SELECT b.id,b.session_id,o.session_id AS source FROM bills b
 JOIN check_allocations ca ON ca.check_id=b.id JOIN portions p ON p.id=ca.portion_id
 JOIN items i ON i.id=p.item_id JOIN orders o ON o.id=i.order_id
 WHERE b.session_id IN members OR o.session_id IN members)
 SELECT '共享份 '||sp.portion_id AS reason FROM shared_portions sp
 JOIN portions p ON sp.portion_id=p.id
 WHERE sp.group_id=${id} AND sp.resolved IS NULL AND p.status!='cancelled'
 UNION SELECT '跨桌账单 '||json_extract(bill.value,'$.id')
 FROM split_orders so JOIN orders o ON so.order_id=o.id
 JOIN split_plans sp ON sp.id=so.plan_id AND sp.version=so.version,
 json_each(sp.document,'$.bills') bill,
 json_each(bill.value,'$.sourceCheckIds') src
 JOIN bills b ON b.id=src.value
 WHERE o.status='sent'
 GROUP BY sp.id,sp.version,bill.key
 HAVING count(DISTINCT b.session_id)>1 AND max(b.session_id IN members)
 UNION SELECT '跨桌账单 '||id FROM charges WHERE session_id!=source
 UNION SELECT '跨桌付款 '||pb.settlement_id FROM paid_bills pb
 JOIN paid_lines pl ON pl.bill_id=pb.bill_id JOIN orders o ON o.id=pl.order_id
 GROUP BY pb.settlement_id HAVING count(DISTINCT o.session_id)>1 AND max(o.session_id IN members)
 UNION SELECT '跨桌付款 '||pa.payment_id FROM payment_allocations pa
 JOIN bills b ON b.id=pa.check_id LEFT JOIN charges ch ON ch.id=b.id
 GROUP BY pa.payment_id HAVING (count(DISTINCT b.session_id)>1 OR max(b.session_id!=ch.source))
 AND max(b.session_id IN members OR ch.source IN members)
 `.execute(tx)
  return rows.rows.map((r) => r.reason)
}

export async function groupViews(
  tx: Tx,
  sessions: DiningView[],
  orders: OrderView[],
): Promise<DiningGroup[]> {
  const groups: DiningGroup[] = []
  for (const [id, rows] of Map.groupBy(sessions, (s) => s.groupId)) {
    if (!id) continue
    const members = new Set(rows.map((s) => s.sessionId))
    const dates = rows.map((s) => s.settledAt).filter((v): v is string => !!v)
    groups.push({
      id,
      sessionIds: rows.map((s) => s.sessionId),
      tableIds: [...new Set(rows.map((s) => s.tableId))],
      guests: rows.reduce((n, s) => n + (s.guests ?? 0), 0),
      present: rows.reduce((n, s) => n + (s.present ?? 0), 0),
      unknown: rows.filter((s) => s.guests === null).length,
      paid: rows.reduce((n, s) => n + s.paid, 0),
      due: orders.reduce(
        (sum, o) => sum + (members.has(o.sessionId) && o.check?.status === 'open' ? o.check.due : 0),
        0,
      ),
      started: rows.map((s) => s.started).sort()[0]!,
      settledAt: dates.length === rows.length ? dates.sort().at(-1)! : null,
      blockers: await blockers(tx, id),
    })
  }
  return groups
}

async function merge(
  tx: Tx,
  day: BusinessDayId,
  c: Extract<GroupCommand, { kind: 'mergeTables' }>,
  rows: Member[],
  at: string,
) {
  requireRule(
    rows.every((r) => !r.groupId && r.assignmentId !== null),
    'GROUP_REQUIRED',
  )
  const id = newId<string>()
  const server = c.server ?? rows[0]!.server
  for (const row of rows) await checkAssignment(tx, c.actor, row.server, server)
  await tx.insertInto('dining_groups').values({ id, day_id: day, created: at, ended: null }).execute()
  const members = rows.map((r, position) => ({
    session_id: r.sessionId,
    group_id: id,
    source: r.tableId,
    location: r.tableId,
    previous_server: r.server,
    position,
    ended: null,
  }))
  await tx.insertInto('group_members').values(members).execute()
  for (const r of rows) await advance(tx, r, server)
  return { entityId: id, orderTransition: 'independent -> grouped', diningChange: { members, server } }
}

async function unmerge(
  tx: Tx,
  c: Extract<GroupCommand, { kind: 'unmergeTables' }>,
  rows: Member[],
  at: string,
) {
  requireRule(!(await blockers(tx, c.groupId)).length, 'GROUP_BLOCKED')
  const overrides = new Map(c.restore?.map((v) => [v.sessionId, v]))
  requireRule(
    overrides.size === (c.restore?.length ?? 0) &&
      [...overrides.keys()].every((k) => rows.some((r) => r.sessionId === k)),
    'INVALID',
  )
  const restored = []
  for (const r of rows) {
    const choice = overrides.get(r.sessionId)
    let tableId = r.tableId
    if (r.assignmentId === null) {
      requireRule(choice?.tableId, 'LOCATION_REQUIRED')
      tableId = (await vacantTable(tx, choice.tableId)).id
      await tx
        .insertInto('assignments')
        .values({ session_id: r.sessionId, table_id: tableId, assigned: at, released: null })
        .execute()
    } else requireRule(!choice?.tableId || choice.tableId === tableId, 'INVALID')
    const server = choice?.server ?? r.previousServer
    await checkAssignment(tx, c.actor, r.server, server)
    await advance(tx, r, server)
    restored.push({ sessionId: r.sessionId, from: r.tableId, tableId, previous: r.server, server })
  }
  await endGroup(tx, c.groupId, at)
  return { entityId: c.groupId, orderTransition: 'grouped -> independent', diningChange: { restored } }
}

async function vacate(
  tx: Tx,
  c: Extract<GroupCommand, { kind: 'vacateTable' }>,
  rows: Member[],
  at: string,
) {
  const moving = rows.filter((r) => r.tableId === c.tableId)
  requireRule(moving.length, 'INVALID')
  requireRule(moving.length < rows.length, 'LAST_TABLE')
  const destination = rows.find((r) => r.tableId === c.toTableId && r.tableId !== c.tableId)
  requireRule(destination, 'LOCATION_REQUIRED')
  const ids = moving.map((r) => r.sessionId)
  const pending = await tx
    .selectFrom('portions as p')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .innerJoin('orders as o', 'o.id', 'i.order_id')
    .select('p.id')
    .where('o.session_id', 'in', ids)
    .where('p.status', '=', 'unsent')
    .execute()
  const selected = new Set(c.portionIds)
  requireRule(
    selected.size === c.portionIds.length &&
      selected.size === pending.length &&
      pending.every((p) => selected.has(p.id)),
    'LOCATION_REQUIRED',
  )
  const source = moving.find((m) => m.assignmentId !== null)
  requireRule(source?.assignmentId, 'INVALID_STATE')
  await tx
    .updateTable('assignments')
    .set({ released: at })
    .where('id', '=', source.assignmentId)
    .returning('id')
    .executeTakeFirstOrThrow()
  await tx
    .updateTable('group_members')
    .set({ location: destination.tableId })
    .where('group_id', '=', c.groupId)
    .where('session_id', 'in', ids)
    .execute()
  const mode = (await tx.selectFrom('dining_policy').select('mode').executeTakeFirstOrThrow()).mode
  const vacancyId = newId<string>()
  await tx
    .insertInto('vacancies')
    .values({
      id: vacancyId,
      group_id: c.groupId,
      table_id: source.tableId,
      at,
      cleared: mode === 'auto' ? at : null,
    })
    .execute()
  for (const row of rows) await advance(tx, row)
  return {
    entityId: vacancyId,
    orderTransition: mode === 'auto' ? 'occupied -> free' : 'occupied -> pending clear',
    diningChange: {
      groupId: c.groupId,
      from: source.tableId,
      to: destination.tableId,
      sessions: ids,
      portionIds: c.portionIds,
      mode,
    },
  }
}

export async function manageGroups(tx: Tx, day: BusinessDayId, c: GroupCommand, at: string) {
  if (c.kind === 'clearVacancy') {
    const row = await tx
      .updateTable('vacancies')
      .set({ cleared: at })
      .where('id', '=', c.vacancyId)
      .where('cleared', 'is', null)
      .where('group_id', 'in', tx.selectFrom('dining_groups').select('id').where('day_id', '=', day))
      .returningAll()
      .executeTakeFirst()
    requireRule(row, 'VERSION_CONFLICT')
    return {
      entityId: row.id,
      orderTransition: 'pending clear -> free',
      diningChange: { tableId: row.table_id, groupId: row.group_id },
    }
  }
  requireRule(new Set(c.targets.map((t) => t.sessionId)).size === c.targets.length, 'INVALID')
  const rows: Member[] = []
  for (const t of c.targets) rows.push(await review(tx, day, t))
  if (c.kind === 'mergeTables') return merge(tx, day, c, rows, at)
  requireRule(
    rows.every((r) => r.groupId === c.groupId),
    'VERSION_CONFLICT',
  )
  const members = await tx
    .selectFrom('group_members')
    .select('session_id')
    .where('group_id', '=', c.groupId)
    .where('ended', 'is', null)
    .execute()
  requireRule(members.length === rows.length, 'GROUP_REQUIRED')
  return c.kind === 'vacateTable' ? vacate(tx, c, rows, at) : unmerge(tx, c, rows, at)
}
