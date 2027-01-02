import { sql } from 'kysely'
import { createHash, randomUUID } from 'node:crypto'
import type { Command, EmployeeRole } from '@dinehalo/contracts'
import { resolveMinute, businessDate, type OrderId, type Version } from '@dinehalo/domain-primitives'
import { selectionPaths } from '@dinehalo/pricing'
import { deliveryShift } from '../m8/index.ts'
import { dispatch } from '../../dispatch.ts'
import { requireRule, Rejected } from '../../platform/errors.ts'
import type { DB, Tx } from '../../platform/schema.ts'
import { encrypt, decrypt } from '../../platform/contacts.ts'
import { activeDay } from '../business-day/index.ts'
import { catalog, current } from '../menu/index.ts'
import { syncKitchen, guardPickup } from '../kitchen/index.ts'
import { counter } from '../dining/index.ts'
import { createQuick } from '../ordering/index.ts'
import { pickup, book } from '../pickup/index.ts'

type Ctx = { actor: string; terminal: string; role: EmployeeRole; requestId: string }
type Operator = Pick<Ctx, 'actor' | 'terminal'>
type Line = { code: string; choices: string[]; revision: number }
type Delivery = { address: string; zip: string; fee: number }
type Web = {
  id: string
  name: string
  due: string
  lines: Line[]
  total: number
  prepaid: boolean
  delivery?: Delivery
}
type Inbox = {
  key: string
  platform: string
  ref: string
  total: number
  proof: string
  status: string
  orderId: string | null
  paymentId: string | null
  principal: number | null
  dayId: string | null
  fee: number
  fingerprint: string | null
}
type Route = {
  orderId: string
  driver: string | null
  state: string
  address: string
  zip: string
  fee: number
  version: number
  receipt: string | null
}
const digest = (data: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(data, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      ),
    )
    .digest('hex')
const text = (v: unknown, max = 64) => {
  requireRule(typeof v === 'string' && v.trim() && v.length <= max, 'INVALID')
  return v.trim()
}
const amount = (v: unknown) => {
  requireRule(typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < 100000000, 'INVALID')
  return v
}
function lines(v: unknown): Line[] {
  requireRule(Array.isArray(v) && v.length > 0 && v.length <= 100, 'INVALID')
  return v.map((l) => {
    requireRule(
      l &&
        Array.isArray(l.choices) &&
        l.choices.length <= 12 &&
        Object.keys(l).every((k) => ['code', 'choices', 'revision'].includes(k)),
      'INVALID',
    )
    return {
      code: text(l.code),
      choices: l.choices.map((x: unknown) => text(x)),
      revision: amount(l.revision),
    }
  })
}
const installed = async (tx: Tx) =>
  (await sql`select 1 from sqlite_master where type='table' and name='m10_inbox'`.execute(tx)).rows
    .length
const setting = async (tx: Tx, key: string) =>
  (await sql<{ value: string }>`select value from m10_settings where key=${key}`.execute(tx)).rows[0]
    ?.value
export async function deliveryConfig(tx: Tx): Promise<{ zips: string[]; minimum: number; fee: number }> {
  return JSON.parse((await setting(tx, 'delivery')) ?? '{"zips":[],"minimum":0,"fee":0}')
}
async function available(tx: Tx, source: string) {
  requireRule((await setting(tx, source)) !== 'paused', 'PAUSED')
}
export async function guardSource(tx: Tx, c: Command) {
  if (c.kind !== 'quick' && c.kind !== 'pickup' && c.kind !== 'changeMode') return
  if (!(await installed(tx))) return
  if (c.kind === 'quick') await available(tx, c.reservation?.source ?? 'counter')
  else if (c.kind === 'changeMode' || c.step === 'collect') {
    requireRule(
      !(await sql`select 1 from m10_delivery where orderId=${c.orderId}`.execute(tx)).rows.length,
      'PICKUP_BLOCKED',
    )
  }
}
export async function m10External(tx: Tx, dayId: string) {
  if (!(await installed(tx))) return []
  return (
    await sql<{
      orderId: string
      paymentId: string
      principal: number
      external: number
      fee: number
    }>`select orderId,paymentId,principal,total as external,fee from m10_inbox where dayId=${dayId} and paymentId is not null`.execute(
      tx,
    )
  ).rows
}
export async function m10Cash(tx: Tx, dayId: string) {
  if (!(await installed(tx))) return []
  return (
    await sql<{
      id: string
      terminal: string
      actor: string
      amount: number
      at: string
    }>`select l.id,l.terminal,l.actor,d.fee as amount,l.at from m10_delivery d join m10_log l on d.receipt=l.id where json_extract(l.detail,'$.feeDay')=${dayId}`.execute(
      tx,
    )
  ).rows
}
export async function m10Fees(tx: Tx, dayId: string) {
  return (await m10Cash(tx, dayId)).reduce((a, e) => a + e.amount, 0)
}
async function prepareDelivery(tx: Tx, id: string, info: Delivery, principal: number, prepaid = false) {
  const cfg = await deliveryConfig(tx)
  requireRule(cfg.zips.includes(info.zip) && info.fee === cfg.fee && principal >= cfg.minimum, 'INVALID')
  const address = text(info.address, 120)
  requireRule(address.length >= 5 && /\d/.test(address) && /\p{L}/u.test(address), 'INVALID')
  await sql`insert into m10_delivery(orderId,address,zip,fee,state,version,receipt) values(${id},${encrypt(address, 'delivery:' + id)},${info.zip},${cfg.fee},'waiting',1,${prepaid || !cfg.fee ? 'included' : null})`.execute(
    tx,
  )
}
async function create(
  tx: Tx,
  key: string,
  items: Line[],
  total: number,
  paid: boolean,
  ctx: Operator,
  at: string,
  web?: Web,
  allowDifference = false,
) {
  const day = await activeDay(tx)
  requireRule(day, 'DAY_CLOSED')
  const when = web?.due ?? at
  const menu = await current(tx, when, await catalog(tx))
  let orderId = '',
    version = 0,
    pickupNumber = 0
  const portions: string[] = []
  const base = () => ({
    dayId: day.id,
    actor: ctx.actor,
    terminal: ctx.terminal,
    commandId: randomUUID(),
  })
  for (const l of lines(items)) {
    const offer = menu.find((o) => o.code === l.code)
    requireRule(offer && offer.revision === l.revision, 'MENU_CHANGED')
    requireRule(
      !offer.basis ||
        offer.groups.every((g) => g.options.some((option) => l.choices.includes(option.id))),
      'INVALID_CHOICES',
    )
    const dish = {
      ...l,
      ...(offer.basis ? { basis: offer.basis, paths: selectionPaths(offer, l.choices) } : {}),
    }
    const result = orderId
      ? await dispatch(tx, { ...base(), kind: 'add', orderId, version, ...dish }, when, 'strict')
      : await createQuick(
          tx,
          await counter(tx, day.id, 'toGo', at),
          { ...base(), kind: 'quick', mode: 'toGo', ...dish },
          when,
        )
    if (!orderId) await book(tx, result.entityId as OrderId, day.id, 'toGo', undefined, at)
    orderId = result.entityId
    version = result.version!
    pickupNumber = result.pickup ?? pickupNumber
    requireRule(result.portionId, 'INVALID')
    portions.push(result.portionId)
  }
  const send: Command = { ...base(), kind: 'send', version, orderId, portionIds: portions }
  await tx
    .insertInto('commands')
    .values({ id: send.commandId, fingerprint: digest(send), result: null })
    .execute()
  const sent = await dispatch(tx, send, at, 'strict')
  await syncKitchen(tx, send, at)
  await tx
    .updateTable('commands')
    .set({ result: JSON.stringify(sent) })
    .where('id', '=', send.commandId)
    .execute()
  const check = await tx
    .selectFrom('checks')
    .select(['id', 'due'])
    .where('order_id', '=', orderId as OrderId)
    .executeTakeFirstOrThrow()
  const fee = web?.delivery?.fee ?? 0
  requireRule(allowDifference || check.due + fee === total, 'MENU_CHANGED')
  if (web) {
    requireRule(
      text(web.name, 48).replace(/\D/g, '').length <= 4 && Date.parse(web.due) > Date.parse(at),
      'BAD_RESERVATION',
    )
    await tx
      .updateTable('pickups')
      .set({ name: web.name, due: web.due })
      .where('order_id', '=', orderId as OrderId)
      .execute()
    if (web.delivery) await prepareDelivery(tx, orderId, web.delivery, check.due, paid)
  }
  const paymentId = paid
    ? (
        await dispatch(
          tx,
          {
            ...base(),
            kind: 'cash',
            version: sent.version!,
            orderId,
            checkId: check.id,
            tendered: check.due,
          },
          at,
          'strict',
        )
      ).paymentId
    : null
  await sql`update m10_inbox set orderId=${orderId},dayId=${day.id},principal=${check.due},paymentId=${paymentId ?? null},fee=${fee},status='accepted' where key=${key}`.execute(
    tx,
  )
  return { orderId, pickup: pickupNumber }
}
export async function acceptWeb(tx: Tx, input: Web, ctx: Operator, at: string) {
  const key = 'web:' + text(input.id, 128)
  const prior = (await sql<Inbox>`select * from m10_inbox where key=${key}`.execute(tx)).rows[0]
  const fingerprint = digest(input)
  if (prior) {
    requireRule(prior.fingerprint === fingerprint && prior.orderId, 'COMMAND_MISMATCH')
    const order = await tx
      .selectFrom('orders as o')
      .innerJoin('quick_sessions as q', 'q.session_id', 'o.session_id')
      .where('o.id', '=', prior.orderId as OrderId)
      .select('q.pickup')
      .executeTakeFirstOrThrow()
    return { orderId: prior.orderId, pickup: order.pickup }
  }
  // Existing website orders remain actionable while new submissions are paused.
  if (input.prepaid)
    requireRule(
      (await sql`select 1 from m7_config where key='lab' and value='1'`.execute(tx)).rows.length,
      'FORBIDDEN',
    )
  await sql`insert into m10_inbox(key,platform,ref,total,proof,status,fingerprint) values(${key},'web',${input.id},${amount(input.total)},${input.prepaid ? 'simulation' : 'on-site'},'received',${fingerprint})`.execute(
    tx,
  )
  return create(tx, key, input.lines, input.total, input.prepaid, ctx, at, input)
}

type Input = Record<string, unknown>
const fields: Record<string, string[]> = {
  board: [],
  pause: ['source', 'paused'],
  configure: ['zips', 'minimum', 'fee'],
  receive: ['platform', 'ref', 'total', 'proof'],
  accept: ['key', 'lines', 'reason'],
  reject: ['key', 'reason'],
  refund: ['key', 'proof'],
  change: ['orderId', 'version', 'name', 'due'],
  delivery: ['orderId', 'version', 'address', 'zip'],
  assign: ['orderId', 'version', 'driver'],
  depart: ['orderId', 'version'],
  failed: ['orderId', 'version', 'reason'],
  delivered: ['orderId', 'version', 'pickup', 'cash'],
  address: ['orderId', 'version'],
}
async function handle(tx: Tx, c: Input, ctx: Ctx, at: string) {
  const action = text(c.action)
  requireRule(
    Object.hasOwn(fields, action) &&
      Object.keys(c).every((k) => ['action', 'commandId', ...fields[action]!].includes(k)),
    'INVALID',
  )
  const manager = ctx.role === 'owner' || ctx.role === 'manager'

  if (action === 'board') {
    const inbox = (await sql<Inbox>`select * from m10_inbox order by rowid desc`.execute(tx)).rows.map(
      (x) => ({ ...x, proof: manager ? x.proof : undefined, fingerprint: undefined }),
    )
    const routes = (
      await sql<
        Omit<Route, 'address'>
      >`select orderId,driver,state,zip,fee,version,receipt from m10_delivery`.execute(tx)
    ).rows
    const drivers = await tx
      .selectFrom('employees')
      .select(['id', 'name'])
      .where('active', '=', 1)
      .where('role', 'in', ['cashier', 'manager', 'owner'])
      .execute()
    const history = (
      await sql`select action,target,at,actor,detail from m10_log order by seq desc limit 100`.execute(
        tx,
      )
    ).rows
    const paused = (
      await sql<{ key: string }>`select key from m10_settings where value='paused'`.execute(tx)
    ).rows.map((r) => r.key)
    return {
      routes,
      drivers,
      inbox,
      paused,
      history: manager ? history : [],
      config: await deliveryConfig(tx),
    }
  }
  if (action === 'pause' || action === 'configure') {
    const key = action === 'pause' ? text(c.source) : 'delivery'
    if (action === 'pause')
      requireRule(
        ['platform', 'phone', 'counter'].includes(key) && typeof c.paused === 'boolean',
        'INVALID',
      )
    else
      requireRule(
        Array.isArray(c.zips) &&
          c.zips.length <= 100 &&
          c.zips.every((z) => typeof z === 'string' && /^\d{5}$/.test(z)),
        'INVALID',
      )
    const value =
      action === 'pause'
        ? c.paused
          ? 'paused'
          : 'open'
        : JSON.stringify({ zips: c.zips, minimum: amount(c.minimum), fee: amount(c.fee) })
    await sql`insert into m10_settings values(${key},${value}) on conflict(key) do update set value=excluded.value`.execute(
      tx,
    )
    return { key, value }
  }
  if (action === 'receive') {
    const platform = text(c.platform).toLowerCase(),
      ref = text(c.ref),
      total = amount(c.total),
      proof = text(c.proof)
    requireRule(/^[a-z0-9_-]+$/.test(platform) && platform !== 'web' && total > 0, 'INVALID')
    const prior = (
      await sql<Inbox>`select * from m10_inbox where platform=${platform} and ref=${ref}`.execute(tx)
    ).rows[0]
    if (prior) {
      requireRule(prior.total === total && prior.proof === proof, 'COMMAND_MISMATCH')
      return { key: prior.key, duplicate: true }
    }
    await available(tx, 'platform')
    const key = randomUUID()
    await sql`insert into m10_inbox(key,platform,ref,total,proof,status) values(${key},${platform},${ref},${total},${proof},'received')`.execute(
      tx,
    )
    return { key, duplicate: false }
  }
  if (['accept', 'refund', 'reject'].includes(action)) {
    const key = text(c.key)
    const prior = (await sql<Inbox>`select * from m10_inbox where key=${key}`.execute(tx)).rows[0]
    requireRule(prior && prior.platform !== 'web', 'NOT_FOUND')
    if (action === 'accept') {
      requireRule(prior.status === 'received', 'INVALID_STATE')
      const reason = c.reason ? text(c.reason, 160) : ''
      if (reason) requireRule(manager, 'FORBIDDEN')
      const items = lines(c.lines)
      return {
        ...(await create(tx, key, items, prior.total, true, ctx, at, undefined, !!reason)),
        items,
        reason,
      }
    }
    requireRule(prior.status === (action === 'refund' ? 'refundPending' : 'received'), 'INVALID_STATE')
    const status = action === 'refund' ? 'refunded' : 'refundPending'
    const evidence = text(action === 'refund' ? c.proof : c.reason)
    await sql`update m10_inbox set status=${status} where key=${key}`.execute(tx)
    return { key, status, evidence }
  }
  const orderId = text(c.orderId) as OrderId
  const row = await tx
    .selectFrom('orders as o')
    .innerJoin('pickups as p', 'p.order_id', 'o.id')
    .innerJoin('quick_sessions as q', 'q.session_id', 'o.session_id')
    .innerJoin('checks as b', 'b.order_id', 'o.id')
    .innerJoin('days as d', 'd.id', 'q.day_id')
    .select([
      'p.name',
      'p.due',
      'p.ready',
      'p.collected',
      'p.zone',
      'p.source',
      'q.pickup',
      'q.day_id',
      'o.version',
      'o.status',
      'b.due as principal',
      'd.date',
      'd.closed',
    ])
    .where('o.id', '=', orderId)
    .executeTakeFirst()
  requireRule(row && !row.collected && ['paid', 'sent'].includes(row.status), 'PICKUP_BLOCKED')
  const route = (await sql<Route>`select * from m10_delivery where orderId=${orderId}`.execute(tx))
    .rows[0]
  if (action === 'delivery' || action === 'change') {
    requireRule(
      !row.closed && row.version === c.version && (!route || route.state === 'waiting'),
      'VERSION_CONFLICT',
    )
    requireRule(
      !(await sql`select 1 from m10_inbox where orderId=${orderId}`.execute(tx)).rows.length,
      'INVALID_STATE',
    )
    const version = (row.version + 1) as Version
    if (action === 'delivery') {
      requireRule(!route && row.source === 'phone', 'INVALID_STATE')
      await prepareDelivery(
        tx,
        orderId,
        { address: text(c.address, 120), zip: text(c.zip, 5), fee: (await deliveryConfig(tx)).fee },
        row.principal,
      )
    } else {
      const name = text(c.name, 48)
      const due = resolveMinute(text(c.due), row.zone)
      const store = await tx.selectFrom('stores').select('cutoff').executeTakeFirstOrThrow()
      requireRule(
        name.replace(/\D/g, '').length <= 4 &&
          due &&
          due.getTime() > Date.now() &&
          businessDate(due, row.zone, store.cutoff) === row.date,
        'BAD_RESERVATION',
      )
      await tx
        .updateTable('pickups')
        .set({ name, due: due.toISOString() })
        .where('order_id', '=', orderId)
        .execute()
    }
    await tx.updateTable('orders').set({ version }).where('id', '=', orderId).execute()
    return { orderId, previous: { name: row.name, due: row.due }, name: c.name, due: c.due }
  }
  requireRule(route && route.version === c.version, 'VERSION_CONFLICT')
  if (action !== 'assign') requireRule(ctx.actor === route.driver, 'FORBIDDEN')
  if (action === 'address') {
    requireRule(['assigned', 'departed'].includes(route.state), 'INVALID_STATE')
    return { address: decrypt(route.address, 'delivery:' + orderId) }
  }
  let driver = route.driver,
    state = route.state,
    receipt = route.receipt,
    feeDay = ''
  if (action === 'assign') {
    requireRule(['waiting', 'assigned', 'failed'].includes(state), 'INVALID_STATE')
    driver = text(c.driver)
    requireRule(
      await tx
        .selectFrom('employees')
        .where('id', '=', driver)
        .where('active', '=', 1)
        .where('role', 'in', ['cashier', 'manager', 'owner'])
        .select('id')
        .executeTakeFirst(),
      'FORBIDDEN',
    )
    state = 'assigned'
  } else if (action === 'depart') {
    requireRule(state === 'assigned' && row.ready, 'PICKUP_BLOCKED')
    state = 'departed'
  } else if (action === 'failed') {
    requireRule(state === 'departed' && text(c.reason, 160), 'INVALID_STATE')
    state = 'failed'
  } else {
    requireRule(
      action === 'delivered' && state === 'departed' && row.pickup === c.pickup,
      'INVALID_STATE',
    )
    if (!receipt) {
      const day = await activeDay(tx)
      requireRule(day && c.cash === route.fee, 'INVALID_STATE')
      feeDay = day.id
      receipt = text(c.commandId)
      if (route.fee > 0) await deliveryShift(tx, day.id, ctx.actor, ctx.terminal, receipt)
    }
    const collect: Command = {
      kind: 'pickup',
      dayId: row.day_id,
      orderId,
      step: 'collect',
      version: row.version,
      terminal: ctx.terminal,
      actor: ctx.actor,
      commandId: text(c.commandId),
    }
    await guardPickup(tx, collect, Date.parse(at))
    await pickup(tx, collect, at)
    state = 'delivered'
  }
  await sql`update m10_delivery set driver=${driver},state=${state},version=version+1,receipt=${receipt},address=${state === 'delivered' ? '' : route.address} where orderId=${orderId}`.execute(
    tx,
  )
  return { orderId, driver, state, feeDay, reason: c.reason }
}

export async function m10(db: DB, input: unknown, ctx: Ctx): Promise<{ status: number; body: unknown }> {
  const c = (input ?? {}) as Input
  const at = new Date().toISOString()
  const id =
    typeof c.commandId === 'string' && c.commandId.length <= 64
      ? c.commandId
      : c.action === 'board' || c.action === 'address'
        ? randomUUID()
        : ''
  const action = typeof c.action === 'string' && Object.hasOwn(fields, c.action) ? c.action : 'invalid'
  const subject = c.key ?? c.orderId ?? c.ref
  const target = typeof subject === 'string' ? subject.slice(0, 128) : ''
  const log = (tx: Tx | DB, detail: unknown) =>
    sql`insert into m10_log(id,requestId,actor,terminal,action,target,at,detail) values(${id},${ctx.requestId},${ctx.actor},${ctx.terminal},${action},${target},${at},${JSON.stringify(detail)})`.execute(
      tx,
    )
  try {
    const body = await db.transaction().execute(async (tx) => {
      requireRule(['cashier', 'manager', 'owner'].includes(ctx.role), 'FORBIDDEN')
      requireRule(action !== 'invalid' && /^[a-zA-Z0-9_-]{1,64}$/.test(id), 'INVALID')
      if (
        ['pause', 'configure', 'reject', 'refund', 'assign'].includes(action) ||
        (action === 'accept' && c.reason)
      )
        requireRule(ctx.role !== 'cashier', 'FORBIDDEN')
      if (action === 'board') return handle(tx, c, ctx, at)
      if (action === 'address') {
        const data = await handle(tx, c, ctx, at)
        await log(tx, { viewed: true })
        return data
      }
      const hash = digest([ctx.actor, ctx.terminal, c])
      const receipt = (
        await sql<{ fingerprint: string; body: string }>`select * from m10_ack where id=${id}`.execute(
          tx,
        )
      ).rows[0]
      if (receipt) {
        requireRule(hash === receipt.fingerprint, 'COMMAND_MISMATCH')
        return JSON.parse(receipt.body)
      }
      const data = await handle(tx, c, ctx, at)
      await log(tx, data)
      await sql`insert into m10_ack values(${id},${hash},${JSON.stringify(data)})`.execute(tx)
      return data
    })
    return { status: 200, body }
  } catch (error) {
    const code = error instanceof Rejected ? error.code : 'UNAVAILABLE'
    await log(db, { error: code })
    if (!(error instanceof Rejected)) throw error
    return { status: code === 'FORBIDDEN' ? 403 : 409, body: { error: code } }
  }
}

export async function externalReceipts(tx: Tx) {
  const indexed = new Map<string, { source: 'web' | 'platform'; amount: number }>()
  if (await installed(tx)) {
    const { rows } = await sql<{
      paymentId: string
      platform: string
      total: number
    }>`select paymentId,platform,total from m10_inbox where paymentId is not null`.execute(tx)
    for (const row of rows)
      indexed.set(row.paymentId, {
        source: row.platform === 'web' ? 'web' : 'platform',
        amount: row.total,
      })
  }
  return indexed
}
