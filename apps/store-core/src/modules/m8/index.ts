import { businessDate, localMinute } from '@dinehalo/domain-primitives'
import { openDay } from '../business-day/index.ts'
import { sql } from 'kysely'
import { Type as T, type Static } from 'typebox'
import { Value } from 'typebox/value'
import type { EmployeeRole, Command } from '@dinehalo/contracts'
import type { DB, Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { effectiveTip, readOps, openOp } from '../billing/index.ts'
import { m10Cash, m10External } from '../m10/index.ts'

type Context = {
  actor: string
  terminal: string
  role: EmployeeRole
  requestId: string
  approve?: (tx: Tx) => Promise<string>
}
const name = T.String({ minLength: 1, maxLength: 100, pattern: '\\S' })
const money = T.Integer({ minimum: 0, maximum: 999999999 })
const request = T.Object(
  {
    action: name,
    drawerRevision: T.Optional(money),
    allowServer: T.Optional(T.Boolean()),
    drawers: T.Optional(
      T.Array(
        T.Object(
          {
            id: name,
            account: name,
            terminal: T.String({ maxLength: 110 }),
            enabled: T.Boolean(),
            amount: money,
            threshold: money,
            blind: T.Boolean(),
          },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 100 },
      ),
    ),
    similarTo: T.Optional(name),
    category: T.Optional(
      T.Union([
        T.Literal('purchase'),
        T.Literal('food'),
        T.Literal('cleaning'),
        T.Literal('office'),
        T.Literal('transport'),
        T.Literal('repair'),
        T.Literal('other'),
      ]),
    ),
    id: name,
    day: name,
    revision: money,
    account: T.Optional(name),
    mode: T.Optional(name),
    amount: T.Optional(money),
    target: T.Optional(name),
    owner: T.Optional(name),
    deadline: T.Optional(name),
    reason: T.Optional(T.String({ maxLength: 160 })),
    attachment: T.Optional(T.String({ maxLength: 160 })),
    blind: T.Optional(T.Boolean()),
    threshold: T.Optional(money),
    reference: T.Optional(name),
    notes: T.Optional(
      T.Array(T.Object({ value: money, count: money }, { additionalProperties: false }), {
        maxItems: 20,
      }),
    ),
  },
  { additionalProperties: false },
)
type Request = Static<typeof request>
type Rate = { items: Record<string, number>; groups: Record<string, number>; fallback?: number }
type Shift = {
  drawerId?: string
  id: string
  account: string
  owner: string
  terminal: string
  opened: string
  mode: string
  blind: boolean
  threshold: number
  stage: 'active' | 'counting' | 'review' | 'handoff' | 'done'
  counts: { actor: string; at: string; amount: number }[]
  review?: { actor: string; reason: string; owner: string; deadline: string }
  signed?: string
  accepted?: string
  closed?: string
}
type Book = {
  revision: number
  shifts: Shift[]
  rates: Rate
  tips: { ref: string; amount: number; owner: string; method: string; actor: string }[]
  deliveries?: { ref: string; shift: string }[]
  sealed?: unknown
}
type Entry = {
  ref: string
  account: string
  shift: string
  amount: number
  kind: string
  actor: string
  at: string
  reason: string
  attachment: string
}

function verify(test: unknown, message = 'INVALID_STATE'): asserts test {
  if (!test) throw new Error(message)
}
function safe(n: number) {
  verify(Number.isSafeInteger(n), 'INVALID_AMOUNT')
  return n
}
export function estimate(net: number, code: string, group: string, rates: Rate) {
  const fixed = Object.hasOwn(rates.items, code) ? rates.items[code] : undefined
  if (fixed !== undefined) return { cost: fixed, source: 'item' }
  const ratio = Object.hasOwn(rates.groups, group) ? rates.groups[group] : rates.fallback
  return ratio === undefined
    ? { cost: null, source: 'missing' }
    : {
        cost: Number((BigInt(net) * BigInt(ratio) + 5000n) / 10000n),
        source: Object.hasOwn(rates.groups, group) ? 'category' : 'store',
      }
}
async function policy(db: DB) {
  const [last] = (
    await sql<{
      seq: number
      body: string
    }>`SELECT seq,body FROM m8_log WHERE result IS NOT NULL AND body->>'action'='schedule' ORDER BY seq DESC LIMIT 1`.execute(
      db,
    )
  ).rows
  return last
    ? {
        revision: last.seq,
        mode: JSON.parse(last.body).mode as string,
        time: JSON.parse(last.body).target as string,
      }
    : { revision: 0, mode: 'manual', time: '08:00' }
}

export async function tickM8(db: DB, at: string) {
  if (!(await sql`SELECT 1 FROM sqlite_master WHERE name='m8_days'`.execute(db)).rows.length) return
  const rule = await policy(db)
  if (rule.mode !== 'scheduled') return
  await db.transaction().execute(async (tx) => {
    if (
      (await sql`SELECT 1 FROM m12_config WHERE key='maintenance' AND value!=''`.execute(tx)).rows.length
    )
      return
    const store = await tx.selectFrom('stores').selectAll().executeTakeFirst()
    if (!store) return
    const instant = new Date(at)
    const local = localMinute(instant, store.zone)
    const date = businessDate(instant, store.zone, store.cutoff)
    if (local.slice(11) !== rule.time) return
    if (
      await tx
        .selectFrom('days')
        .select('id')
        .where((eb) => eb.or([eb('closed', 'is', null), eb('date', '=', date)]))
        .executeTakeFirst()
    )
      return
    const ref = 'schedule-' + date
    const day = await openDay(tx, at)
    await save(tx, day.entityId, await book(tx, day.entityId))
    await sql`INSERT INTO m8_log VALUES(NULL,${ref},'Store Core','scheduler',${ref},${at},${JSON.stringify({ action: 'scheduled', rule })},${JSON.stringify(day)},NULL)`.execute(
      tx,
    )
  })
}
async function book(db: DB, day: string): Promise<Book> {
  const [row] = (await sql<{ body: string }>`SELECT body FROM m8_days WHERE day=${day}`.execute(db)).rows
  return row
    ? JSON.parse(row.body)
    : { revision: 0, shifts: [], rates: { items: {}, groups: {} }, tips: [] }
}
async function save(tx: Tx, day: string, b: Book) {
  b.revision++
  await sql`INSERT INTO m8_days(day,body) VALUES(${day},${JSON.stringify(b)}) ON CONFLICT(day) DO UPDATE SET body=excluded.body`.execute(
    tx,
  )
}
export async function blindCount(db: DB, actor: string) {
  if (!(await sql`SELECT 1 FROM sqlite_master WHERE name='m8_days'`.execute(db)).rows.length)
    return false
  const r =
    await sql`SELECT 1 FROM m8_days b, json_each(b.body,'$.shifts') s WHERE s.value->>'owner'=${actor} AND s.value->>'stage'='counting' AND s.value->>'blind'=1 AND json_array_length(s.value,'$.counts')=0 LIMIT 1`.execute(
      db,
    )
  return !!r.rows.length
}

async function report(tx: Tx, day: string, b: Book) {
  const entries = (
    await sql<Entry>`SELECT e.*,l.body->>'category' AS category,l.result->>'approver' AS approver FROM m8_entries e LEFT JOIN m8_log l ON e.ref=l.command AND l.result IS NOT NULL WHERE e.day=${day} ORDER BY e.rowid`.execute(
      tx,
    )
  ).rows
  const links = new Map(
    (await sql<{ op: string; shift: string }>`SELECT * FROM m8_links`.execute(tx)).rows.map((r) => [
      r.op,
      r.shift,
    ]),
  )
  const ops = (await readOps(tx)).filter((o) => o.dayId === day)
  const payments = ops
    .filter((o) => o.status === 'succeeded')
    .map((o) => ({
      id: o.id,
      original: o.paymentId,
      shift: links.get(o.id) ?? null,
      actor: o.actor,
      at: o.at,
      terminal: o.terminal,
      method: o.method,
      device: o.deviceId,
      kind: o.action,
      amount: o.amount,
      tip: o.tip,
      orders: o.orderIds,
      shares: o.shares,
    }))
  const external = await m10External(tx, day)
  const delivery = await m10Cash(tx, day)
  const balances = b.shifts.map((s) => {
    const amounts = entries.filter((e) => e.shift === s.id).map((e) => e.amount)
    const opening = entries
      .filter((e) => e.shift === s.id && e.kind === 'opening')
      .reduce((n, e) => n + e.amount, 0)
    const other = safe(amounts.reduce((a, n) => a + n, 0) - opening)
    for (const p of payments) if (p.shift === s.id && p.method === 'cash') amounts.push(p.amount)
    for (const d of delivery)
      if (b.deliveries?.some((link) => link.ref === d.id && link.shift === s.id)) amounts.push(d.amount)
    const expected = safe(amounts.reduce((a, n) => a + n, 0))
    const counted = s.counts.at(-1)?.amount
    return {
      ...s,
      opening,
      other,
      expected,
      difference: counted === undefined ? null : counted - expected,
    }
  })
  const rows = (
    await sql<{
      orderId: string
      code: string
      portion: string
      category: string
      source: string
      server: string
      net: number
      tax: number
      discount: number
    }>`SELECT o.id AS orderId,i.code,p.id AS portion,COALESCE(json_extract(p.original_offer,'$.categories[0]'),'') AS category,COALESCE(q.mode,'table') AS source,so.server,p.total-p.tax AS net,p.tax,COALESCE(json_extract(p.snapshot,'$.discount'),0) AS discount FROM orders o JOIN sessions s ON s.id=o.session_id JOIN items i ON i.order_id=o.id JOIN portions p ON p.item_id=i.id LEFT JOIN quick_sessions q ON q.session_id=s.id LEFT JOIN service_origins so ON so.session_id=s.id WHERE s.day_id=${day} AND p.status='sent' AND o.status='paid'`.execute(
      tx,
    )
  ).rows
  const dishes = rows.map((r) => ({ ...r, ...estimate(r.net, r.code, r.category, b.rates) }))
  const covered = dishes.filter((d) => d.cost !== null)
  const guests = (
    await sql<{
      n: number
    }>`SELECT COALESCE(sum(d.guests),0) AS n FROM dining_sessions d JOIN sessions s ON d.session_id=s.id WHERE s.day_id=${day} AND EXISTS(SELECT 1 FROM orders o WHERE o.session_id=s.id AND o.status='paid')`.execute(
      tx,
    )
  ).rows[0]!.n
  const tips = ops
    .filter(
      (o) =>
        o.action === 'charge' &&
        o.status === 'succeeded' &&
        !ops.some((a) => a.paymentId === o.id && a.action === 'void' && a.status === 'succeeded'),
    )
    .map((o) => ({
      id: o.id,
      actor: o.actor,
      amount:
        (effectiveTip(ops, o) ?? 0) -
        ops
          .filter((a) => a.paymentId === o.id && a.status === 'succeeded' && a.action === 'refund')
          .reduce((n, a) => n + (a.tip ?? 0), 0),
      assigned: b.tips.find((t) => t.ref === o.id),
    }))
    .filter((t) => t.amount > 0)
  const expenses = -entries
    .filter((e) => ['expense', 'packaging', 'reverse-expense', 'reverse-packaging'].includes(e.kind))
    .reduce((n, e) => n + e.amount, 0)
  return {
    payments,
    entries,
    balances,
    guests,
    tips,
    dishes,
    external,
    delivery,
    expenses,
    net: safe(
      payments.reduce((n, p) => n + p.amount, 0) +
        delivery.reduce((n, d) => n + d.amount, 0) +
        external.reduce((n, p) => n + p.external, 0),
    ),
    sales: dishes.reduce((n, d) => n + d.net, 0),
    cost: covered.length ? covered.reduce((n, d) => n + d.cost!, 0) : null,
    covered: covered.length,
    missing: dishes.length - covered.length,
    pending: ops.filter(openOp).map((o) => o.id),
  }
}

async function hasShifts(tx: Tx) {
  return !!(
    await sql`SELECT 1 FROM m8_days WHERE json_array_length(body,'$.shifts')>0 LIMIT 1`.execute(tx)
  ).rows.length
}
async function legacyMode(tx: Tx) {
  if (!(await sql`SELECT 1 FROM sqlite_master WHERE name='m8_days'`.execute(tx)).rows.length) return true
  if (await hasShifts(tx)) return false
  if (!(await tx.selectFrom('employees').select('id').executeTakeFirst())) return true
  if (!(await sql`SELECT 1 FROM sqlite_master WHERE name='m8_policy'`.execute(tx)).rows.length)
    return true
  return !!(await sql`SELECT 1 FROM m8_policy WHERE id=1 AND legacy=1`.execute(tx)).rows.length
}
async function drawerPolicy(tx: Tx, template: Awaited<ReturnType<typeof defaults>>) {
  const [row] = (
    await sql<{
      body: string
    }>`SELECT body FROM m8_log WHERE body->>'action'='drawers' AND result IS NOT NULL ORDER BY seq DESC LIMIT 1`.execute(
      tx,
    )
  ).rows
  const saved = row ? (JSON.parse(row.body) as Request) : undefined
  const devices = (
    await tx.selectFrom('identity_devices').select(['id', 'name']).orderBy('id').execute()
  ).map((d) => ({ terminal: 'POS-' + d.id, name: d.name }))
  const base = { amount: 0, enabled: true, blind: template.blind, threshold: template.threshold }
  const drawers =
    saved?.drawers ??
    (template.mode === 'station' && devices.length
      ? devices.map((d) => ({
          ...base,
          id: d.terminal,
          terminal: d.terminal,
          account: d.name.slice(0, 80) + '钱箱',
        }))
      : [{ ...base, id: 'front', account: '前台钱箱', terminal: '' }])
  return {
    revision: saved ? saved.revision + 1 : 0,
    allowServer: saved?.allowServer ?? false,
    devices,
    drawers,
  }
}
async function defaults(tx: Tx) {
  const [row] = (
    await sql<{
      body: string
    }>`SELECT body FROM m8_log WHERE body->>'action'='template' AND result IS NOT NULL ORDER BY seq DESC LIMIT 1`.execute(
      tx,
    )
  ).rows
  const saved = row ? (JSON.parse(row.body) as Request) : undefined
  return {
    mode: saved?.mode ?? 'shared',
    blind: saved?.blind ?? false,
    threshold: saved?.threshold ?? 0,
    owner: saved?.owner ?? '',
    revision: saved ? saved.revision + 1 : 0,
  }
}
function assigned(shifts: Shift[], actor: string | undefined, terminal: string) {
  return (
    shifts.find((s) => s.mode === 'server' && s.owner === actor) ??
    shifts.find((s) => s.mode === 'station' && s.terminal === terminal) ??
    shifts.find((s) => s.mode === 'shared')
  )
}
export async function activeDrawer(tx: Tx, actor: string, terminal: string) {
  const legacy = await legacyMode(tx)
  const day = await tx.selectFrom('days').where('closed', 'is', null).select('id').executeTakeFirst()
  const row =
    day && !legacy
      ? assigned(
          (await book(tx, day.id)).shifts.filter((s) => s.stage !== 'done'),
          actor,
          terminal,
        )
      : undefined
  return { legacy, account: row?.account ?? '', stage: row?.stage ?? '' }
}
class Similar extends Error {
  readonly ref: string
  constructor(ref: string) {
    super('SIMILAR')
    this.ref = ref
  }
}
function responsible(b: Book, actor: string | undefined, terminal: string) {
  const shift = assigned(
    b.shifts.filter((s) => s.stage !== 'done'),
    actor,
    terminal,
  )
  requireRule(shift?.stage === 'active', 'SHIFT_REQUIRED')
  return shift.id
}

export async function deliveryShift(tx: Tx, day: string, actor: string, terminal: string, ref: string) {
  if (await legacyMode(tx)) return
  const b = await book(tx, day)
  b.deliveries ??= []
  b.deliveries.push({ ref, shift: responsible(b, actor, terminal) })
  await save(tx, day, b)
}

export async function beforeShift(tx: Tx, c: Command, at: string) {
  if (!('dayId' in c)) return
  if (await legacyMode(tx)) return
  const b = await book(tx, c.dayId)
  if (c.kind === 'closeDay') {
    requireRule(b.shifts.every((s) => s.stage === 'done') && !b.sealed, 'UNFINISHED')
    b.sealed = { ...(await report(tx, c.dayId, b)), at }
    await save(tx, c.dayId, b)
    return
  }
  if (
    c.kind !== 'cash' &&
    c.kind !== 'payBills' &&
    c.kind !== 'takePayment' &&
    c.kind !== 'adjustPayment'
  )
    return
  // A store that hasn't opened its first drawer can still operate card-only.
  if ((c.kind === 'takePayment' || c.kind === 'adjustPayment') && !(await hasShifts(tx))) {
    const card =
      c.kind === 'takePayment'
        ? c.method === 'card'
        : (await readOps(tx)).some(
            (o) => o.id === c.paymentId && o.action === 'charge' && o.method === 'card',
          )
    if (card) return
  }
  if (c.kind === 'adjustPayment' && b.tips.some((t) => t.ref === c.paymentId))
    requireRule(c.action === 'refund' && c.tip === 0, 'PAID_LOCK')
  await sql`INSERT INTO m8_links(op,shift) VALUES(${c.commandId},${responsible(b, c.actor, c.terminal)})`.execute(
    tx,
  )
  await save(tx, c.dayId, b)
}
async function change(tx: Tx, b: Book, c: Request, ctx: Context, at: string) {
  const { actor, terminal, role } = ctx
  const manager = role === 'manager' || role === 'owner'
  const { action, account, amount, day, id, owner, reason, reference, target } = c
  const active = b.shifts.filter((s) => s.stage !== 'done')
  const current = active.find((s) => s.account === account)
  function admin() {
    verify(manager, 'FORBIDDEN')
  }
  if (action === 'open') {
    admin()
    const mode = c.mode ?? 'shared'
    verify(
      account &&
        !current &&
        amount !== undefined &&
        owner &&
        ['station', 'shared', 'server'].includes(mode),
    )
    verify(
      !active.some((s) =>
        mode === 'server'
          ? s.mode === 'server' && s.owner === owner
          : s.mode !== 'server' && (mode === 'shared' || s.mode === 'shared' || s.terminal === terminal),
      ),
    )
    const s: Shift = {
      id,
      account,
      owner,
      terminal,
      mode,
      opened: at,
      blind: c.blind ?? mode === 'station',
      stage: 'active',
      counts: [],
      threshold: c.threshold ?? 0,
    }
    b.shifts.push(s)
    await add(s, amount, 'opening')
    return
  }
  if (action === 'rate') {
    admin()
    verify(amount !== undefined && (c.mode === 'item' || amount <= 10000))
    if (c.mode === 'store') b.rates.fallback = amount
    else {
      verify(
        target &&
          ['item', 'category'].includes(c.mode ?? '') &&
          !Object.hasOwn(Object.prototype, target),
      )
      const map = c.mode === 'item' ? b.rates.items : b.rates.groups
      map[target] = amount
    }
    return
  }
  verify(current, 'NO_SHIFT')
  const s = current
  const view = await report(tx, day, b)
  const row = view.balances.find((r) => r.id === s.id)!
  async function add(shift: Shift, n: number, kind: string) {
    await sql`INSERT INTO m8_entries(ref,day,account,shift,amount,kind,actor,at,reason,attachment) VALUES(${id},${day},${shift.account},${shift.id},${safe(n)},${kind},${actor},${at},${reason ?? ''},${c.attachment ?? ''})`.execute(
      tx,
    )
  }
  if (action === 'counting') {
    verify((manager || actor === s.owner) && s.stage === 'active')
    s.stage = 'counting'
  } else if (action === 'count') {
    verify(s.stage === 'counting' && actor === s.owner)
    const n = c.notes?.length
      ? c.notes.reduce((sum, n) => {
          verify([1, 5, 10, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000].includes(n.value))
          return safe(sum + n.value * n.count)
        }, 0)
      : amount
    verify(n !== undefined && !(amount !== undefined && c.notes?.length))
    s.counts.push({ amount: n, actor, at })
    if (Math.abs(n - row.expected) <= s.threshold || s.counts.length >= 2) s.stage = 'review'
  } else if (action === 'review') {
    admin()
    verify(s.stage === 'review')
    if (row.difference || view.pending.length)
      verify(reason?.trim() && owner && c.deadline && Number.isFinite(Date.parse(c.deadline)))
    s.review = { actor, reason: reason ?? '', owner: owner ?? actor, deadline: c.deadline ?? '' }
    s.stage = 'handoff'
  } else if (action === 'sign') {
    verify(s.stage === 'handoff' && !s.signed && actor === s.owner)
    s.signed = actor
  } else if (action === 'accept') {
    verify(
      s.stage === 'handoff' && s.signed && (s.mode === 'shared' || s.signed !== actor) && !s.accepted,
    )
    s.accepted = actor
    s.stage = 'done'
    s.closed = at
  } else {
    const spending = action === 'expense' || action === 'packaging'
    const privileged =
      action === 'transfer' || action === 'reverse' || (spending && (amount ?? 0) > 5000)
    if (!manager)
      verify(
        role === 'cashier' && (spending || privileged) && assigned(active, actor, terminal)?.id === s.id,
        'FORBIDDEN',
      )
    verify(s.stage === 'active' && reason?.trim())
    if (action === 'expense') verify(c.category, 'INVALID')
    const n =
      action === 'tip'
        ? view.tips.find((t) => t.id === reference)?.amount
        : action === 'reverse'
          ? Math.abs(view.entries.find((e) => e.ref === reference && e.shift === s.id)?.amount ?? 0)
          : amount
    if (action !== 'drawer') {
      const [prior] = (
        await sql<{
          command: string
        }>`SELECT command FROM m8_log WHERE result IS NOT NULL AND at>=${new Date(Date.parse(at) - 30000).toISOString()} AND body->>'day'=${day} AND body->>'account'=${account!} AND body->>'action'=${action} AND trim(body->>'reason')=${reason!.trim()} AND result->>'amount'=${n ?? 0} ORDER BY seq DESC LIMIT 1`.execute(
          tx,
        )
      ).rows
      if (prior && prior.command !== c.similarTo) throw new Similar(prior.command)
    }
    let approver: string | undefined
    if (privileged) {
      verify(ctx.approve, 'APPROVAL_REQUIRED')
      approver = await ctx.approve(tx)
    }
    verify(!spending || !!amount)
    const info = { amount: n ?? 0, ...(approver ? { approver } : {}) }
    if (action === 'drawer') await add(s, 0, 'drawer')
    else if (action === 'reverse') {
      const old = view.entries.filter((e) => e.ref === reference)
      verify(
        reference &&
          old.length &&
          old.some((e) => e.shift === s.id) &&
          !view.entries.some((e) => e.attachment === reference && e.kind.startsWith('reverse-')),
      )
      c.attachment = reference
      for (const e of old) {
        verify(['deposit', 'expense', 'packaging', 'transfer', 'withdraw'].includes(e.kind))
        const source = active.find((a) => a.id === e.shift && a.stage === 'active')
        verify(source)
        if (e.amount > 0) verify(view.balances.some((r) => r.id === source.id && r.expected >= e.amount))
        await add(source, -e.amount, 'reverse-' + e.kind)
      }
    } else if (action === 'tip') {
      const t = view.tips.find((t) => t.id === reference)
      const method = c.mode
      verify(t && !t.assigned && owner && method && ['payroll', 'cash', 'offset'].includes(method))
      verify(!(await readOps(tx)).some((o) => o.paymentId === t.id && openOp(o)))
      if (method === 'offset')
        verify(s.mode === 'server' && s.owner === owner && row.expected >= t.amount)
      if (method !== 'payroll') {
        verify(row.expected >= t.amount)
        await add(s, -t.amount, method)
      }
      b.tips.push({ ref: t.id, amount: t.amount, actor, owner, method })
    } else {
      verify(amount && ['deposit', 'expense', 'packaging', 'withdraw', 'transfer'].includes(action))
      verify(action === 'deposit' || row.expected >= amount)
      await add(s, action === 'deposit' ? amount : -amount, action)
      if (action === 'transfer') {
        const dest = active.find(
          (other) => other.account === target && other.id !== s.id && other.stage === 'active',
        )
        verify(dest)
        await add(dest, amount, 'transfer')
      }
    }
    return info
  }
}

export async function m8(
  db: DB,
  input: unknown,
  ctx: Context,
): Promise<{ status: number; body: unknown }> {
  const at = new Date().toISOString()
  const { actor, terminal, role, requestId } = ctx
  const manager = role === 'owner' || role === 'manager'
  if (!manager && role !== 'cashier' && role !== 'server')
    return { status: 403, body: { error: 'FORBIDDEN' } }
  if (
    Value.Check(
      T.Object({ action: T.Literal('receipt'), id: name }, { additionalProperties: false }),
      input,
    )
  ) {
    const [row] = (
      await sql<{
        result: string
      }>`SELECT result FROM m8_log WHERE command=${input.id} AND actor=${actor} AND terminal=${terminal} AND result IS NOT NULL`.execute(
        db,
      )
    ).rows
    return {
      status: 200,
      body: row ? { found: true, result: JSON.parse(row.result) } : { found: false },
    }
  }
  const view = Value.Check(
    T.Object({ action: T.Literal('view'), day: T.Optional(name) }, { additionalProperties: false }),
    input,
  )
  if (!view && !Value.Check(request, input)) return { status: 400, body: { error: 'INVALID' } }
  const c = input as Request
  const key = JSON.stringify(c, (k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  )
  try {
    const body = await db.transaction().execute(async (tx) => {
      const days = await tx
        .selectFrom('days')
        .select(['id', 'date', 'closed'])
        .orderBy('opened', 'desc')
        .execute()
      let day = c.day ?? days.find((d) => !d.closed)?.id
      const schedule = await policy(tx)
      const template = await defaults(tx)
      if (view) {
        const employees = await tx
          .selectFrom('employees')
          .select(['id', 'name', 'active', 'role'])
          .where('role', 'in', ['cashier', 'manager', 'owner', 'server'])
          .execute()
        const shared = {
          template,
          ...(manager ? { drawerPolicy: await drawerPolicy(tx, template) } : {}),
          legacy: await legacyMode(tx),
          employees: employees.filter((e) => e.active),
          names: Object.fromEntries(employees.map((e) => [e.id, e.name])),
        }
        if (!day) return { ...shared, days, revision: 0, balances: [], schedule }
        verify(days.some((d) => d.id === day))
        const b = await book(tx, day)
        const blind = await blindCount(tx, actor)
        if (blind || !manager) {
          const detail = blind ? undefined : await report(tx, day, b)
          const visible = detail?.balances ?? []
          const balances = b.shifts
            .filter((s) => !blind || s.owner === actor)
            .map((s) => ({
              id: s.id,
              account: s.account,
              stage: s.stage,
              owner: s.owner,
              mode: s.mode,
              blind: s.blind,
              signed: s.signed,
              counts: s.owner === actor ? s.counts : [],
              ...(s.owner === actor && (!s.blind || s.counts.length)
                ? {
                    opening: visible.find((v) => v.id === s.id)?.opening,
                    other: visible.find((v) => v.id === s.id)?.other,
                    expected: visible.find((v) => v.id === s.id)?.expected,
                    difference: visible.find((v) => v.id === s.id)?.difference,
                  }
                : {}),
            }))
          const own = assigned(
            b.shifts.filter((s) => s.stage !== 'done'),
            actor,
            terminal,
          )
          return {
            ...shared,
            day,
            days,
            revision: b.revision,
            balances,
            blind,
            sealed: !!b.sealed,
            entries:
              detail?.entries.filter((e) => e.shift === own?.id && (!own?.blind || own.counts.length)) ??
              [],
          }
        }
        return {
          day,
          days,
          revision: b.revision,
          balances: [],
          schedule,
          ...shared,
          rates: b.rates,
          sealed: !!b.sealed,
          ...(b.sealed ?? (await report(tx, day, b))),
        }
      }
      const [prev] = (
        await sql<{
          body: string
          result: string
          actor: string
          terminal: string
        }>`SELECT * FROM m8_log WHERE command=${c.id} AND result IS NOT NULL`.execute(tx)
      ).rows
      if (prev) {
        verify(
          prev.actor === actor && prev.terminal === terminal && prev.body === key,
          'COMMAND_MISMATCH',
        )
        return JSON.parse(prev.result) as unknown
      }
      verify(!(await blindCount(tx, actor)) || c.action === 'count', 'FORBIDDEN')
      const responsibleEmployee =
        c.owner ?? (c.action === 'open' && template.revision ? template.owner : '')
      if (responsibleEmployee) {
        const staff = await tx.selectFrom('employees').select(['id', 'role', 'active']).execute()
        verify(
          !staff.length ||
            staff.some(
              (p) => p.id === responsibleEmployee && p.active && !['kitchen', 'expo'].includes(p.role),
            ),
          'INVALID',
        )
      }
      let info
      if (c.action === 'drawers') {
        verify(role === 'owner', 'FORBIDDEN')
        const p = await drawerPolicy(tx, template)
        verify(day === 'policy' && c.revision === p.revision, 'VERSION_CONFLICT')
        const currentDay = days.find((d) => !d.closed)
        if (currentDay)
          verify(
            (await book(tx, currentDay.id)).shifts.every((s) => s.stage === 'done'),
            'DRAWER_BUSY',
          )
        const rows = c.drawers
        verify(rows && c.allowServer !== undefined, 'INVALID')
        verify(
          new Set(rows.map((r) => r.id)).size === rows.length &&
            new Set(rows.map((r) => r.account.trim().toLowerCase())).size === rows.length &&
            rows.every((r) => r.account === r.account.trim()),
          'DRAWER_NAME',
        )
        verify(
          p.drawers.every((old) => rows.some((r) => r.id === old.id)),
          'INVALID',
        )
        const on = rows.filter((r) => r.enabled)
        verify(
          on.length <= 1 ||
            (on.every((r) => r.terminal) && new Set(on.map((r) => r.terminal)).size === on.length),
          'DRAWER_BINDING',
        )
        verify(
          on.every((r) => !r.terminal || p.devices.some((d) => d.terminal === r.terminal)),
          'DRAWER_BINDING',
        )
      } else if (c.action === 'template') {
        verify(!(await drawerPolicy(tx, template)).revision, 'VERSION_CONFLICT')
        verify(role === 'owner', 'FORBIDDEN')
        verify(day === 'policy' && c.revision === template.revision, 'VERSION_CONFLICT')
        verify(
          (c.mode === 'shared' || c.mode === 'station') &&
            c.blind !== undefined &&
            c.threshold !== undefined,
          'INVALID',
        )
      } else if (c.action === 'schedule') {
        verify(manager && day === 'policy' && c.revision === schedule.revision, 'VERSION_CONFLICT')
        verify(
          c.mode === 'manual' ||
            (c.mode === 'scheduled' && c.target && /^([01]\d|2[0-3]):[0-5]\d$/.test(c.target)),
          'INVALID',
        )
      } else {
        if (day === 'new' && c.action === 'open' && manager) {
          verify(!days.some((d) => !d.closed), 'VERSION_CONFLICT')
          day = (await openDay(tx, at)).entityId
        } else
          verify(
            days.some((d) => d.id === day && !d.closed),
            'DAY_CLOSED',
          )
        const b = await book(tx, day)
        verify(c.revision === b.revision && !b.sealed, 'VERSION_CONFLICT')
        const draft = { ...c, day }
        if (draft.action === 'open' && template.revision) {
          draft.owner ??= template.owner || actor
          draft.mode ??= template.mode
          draft.blind ??= template.blind
          draft.threshold ??= template.threshold
        }
        let drawerId: string | undefined
        if (draft.action === 'open') {
          const p = await drawerPolicy(tx, template)
          if (p.revision || p.devices.length || c.drawerRevision !== undefined) {
            verify(c.drawerRevision === p.revision, 'DRAWER_CHANGED')
            if (c.mode === 'server') {
              verify(p.allowServer && c.owner, 'DRAWER_BINDING')
              const employee = await tx
                .selectFrom('employees')
                .select('name')
                .where('id', '=', c.owner)
                .executeTakeFirst()
              verify(
                employee &&
                  c.account === '代收 · ' + employee.name.slice(0, 72) + ' · ' + c.owner.slice(-6),
                'DRAWER_BINDING',
              )
              draft.blind = false
              draft.threshold = 0
            } else {
              const row = p.drawers.find((r) => r.enabled && (!r.terminal || r.terminal === terminal))
              verify(
                row && row.account === c.account && c.mode === (row.terminal ? 'station' : 'shared'),
                'DRAWER_BINDING',
              )
              draft.blind = row.blind
              draft.threshold = row.threshold
              drawerId = row.id
            }
          }
        }
        info = await change(tx, b, draft, ctx, at)
        if (drawerId) b.shifts[b.shifts.length - 1]!.drawerId = drawerId
        await save(tx, day, b)
      }
      const result = { ok: true, id: c.id, day, revision: c.revision + 1, ...info }
      await sql`INSERT INTO m8_log VALUES(NULL,${c.id},${actor},${terminal},${requestId},${at},${key},${JSON.stringify(result)},NULL)`.execute(
        tx,
      )
      return result
    })
    return { status: 200, body }
  } catch (error) {
    const message =
      error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'STORAGE_ERROR'
    if (!view)
      await sql`INSERT INTO m8_log VALUES(NULL,${c.id},${actor},${terminal},${requestId},${at},${key},NULL,${message})`
        .execute(db)
        .catch(() => {})
    return {
      status: message === 'STORAGE_ERROR' ? 500 : message === 'FORBIDDEN' ? 403 : 409,
      body: { error: message, ...(error instanceof Similar ? { ref: error.ref } : {}) },
    }
  }
}
