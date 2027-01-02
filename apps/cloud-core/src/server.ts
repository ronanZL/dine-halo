import { createHash, randomUUID } from 'node:crypto'
import { Pool, type PoolClient } from 'pg'
import Fastify from 'fastify'
import { compile, type Menu, type Override, type Settings } from '@dinehalo/pricing'
import { calculate, check, draft, trial, validate, StudioError, type Line } from './menu.ts'
import { page } from './web.ts'
import { changeset, compose, differences } from './increment.ts'
import { validMenuShape } from '@dinehalo/contracts'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
type Beat = {
  baseline?: { menu: Menu; key: string }
  version: number
  digest?: string | null
  paused: boolean
  remaining: Record<string, number>
  overrides: Override[]
  settings?: Settings
  delivery: { zips: string[]; minimum: number; fee: number }
}
type Request = Beat & {
  mode?: 'merge' | 'replace'
  basis?: string | null
  replaceConfirmed?: boolean
  previous?: number
  generation: number
  eventsOnly?: boolean
  events: { seq: number; id: string; net: number }[]
  source: string
  format: string
  menu: Menu
  reason: string
  approved: boolean
  base: number
  rollback: number
  samples: Parameters<typeof trial>[1]
  id: string
  secret: string
  due: string
  lines: Line[]
  zip: string
  address: string
  total: number
  name: string
  prepaid: boolean
  orderId: string
  pickup: number
  progress: string
}
type Ticket = {
  reservations: [string, number][]
  id: string
  name: string
  due: string
  lines: (Line & { revision: number })[]
  total: number
  prepaid: boolean
  delivery?: { zip: string; fee: number; address: string }
  version: number
  status: string
  created: number
  updated: number
  payment: string
  reason?: string
  pickup?: number
  orderId?: string
}
type Merchant = {
  slug: string
  manager: string
  host: string
  lab: boolean
  generation: number
  through: number
  active: number
  heartbeat: number
  beat: Beat | null
}
function publicView(t: Ticket) {
  const { id, due, total, status, updated, payment, reason, pickup } = t
  return { id, due, total, status, updated, payment, reason, pickup }
}
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0
function accepting(beat: Beat | null, heartbeat: number, now: number) {
  return !!(beat?.version && !beat.paused && now - heartbeat <= 60000)
}
const token = (s: string) => typeof s === 'string' && /^[\w-]{24,100}$/.test(s)
const label = (s: string, n: number) => typeof s === 'string' && s.trim().length > 0 && s.length <= n
const fingerprint = (r: Request) =>
  hash(
    JSON.stringify([
      r.lines.map((l) => [l.code, l.choices]),
      r.due,
      r.name,
      r.total,
      r.version,
      r.prepaid,
      r.zip,
      r.address,
    ]),
  )
export async function createCloud(url: string, clock = Date.now) {
  const pool = new Pool({ connectionString: url })
  await pool.query(`
 CREATE TABLE IF NOT EXISTS tenants(slug text PRIMARY KEY,manager text NOT NULL,host text NOT NULL,lab boolean NOT NULL,generation int DEFAULT 1,through int DEFAULT 0,active int DEFAULT 0,heartbeat float8 DEFAULT 0,beat jsonb);
 CREATE TABLE IF NOT EXISTS menu_releases(slug text,version int,menu jsonb NOT NULL,reason text,review jsonb,PRIMARY KEY(slug,version));
 CREATE TABLE IF NOT EXISTS copies(slug text,seq int,id text,body jsonb,PRIMARY KEY(slug,seq),UNIQUE(slug,id));
 CREATE TABLE IF NOT EXISTS web_orders(slug text,id text,secret text,fingerprint text,ticket jsonb,PRIMARY KEY(slug,id));
 CREATE TABLE IF NOT EXISTS cloud_audit(at_ms float8,slug text,action text,subject text,result text);`)
  async function provision(store: string, manager: string, host: string, lab = false) {
    check(token(manager) && token(host) && manager !== host && /^[\w-]{1,80}$/.test(store))
    await pool.query(
      'INSERT INTO tenants(slug,manager,host,lab) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [store, hash(manager), hash(host), lab],
    )
  }
  const app = Fastify({ bodyLimit: 512000 })
  const sessions = new Map<string, { store: string; manager: string; expires: number }>()
  const cookieName = (store: string) => 'dh_manager_' + store
  function sessionKey(store: string, cookies = '') {
    const prefix = cookieName(store) + '='
    return hash(
      cookies
        .split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith(prefix))
        ?.slice(prefix.length) ?? '',
    )
  }
  function valid(key: string, tenant: Merchant) {
    const session = sessions.get(key)
    return (
      session?.store === tenant.slug && session.manager === tenant.manager && session.expires > clock()
    )
  }
  const cookie = (store: string, value: string) =>
    cookieName(store) +
    '=' +
    value +
    '; Path=/; HttpOnly; SameSite=Strict' +
    (value ? '' : '; Max-Age=0')
  app.addHook('onClose', async () => {
    await pool.end()
  })
  app.addHook('onRequest', async (_, rep) => {
    rep
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .header(
        'content-security-policy',
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      )
  })
  app.get('/shop/:store', async (_, reply) => reply.type('text/html; charset=utf-8').send(page(false)))
  for (const route of ['manage', 'login']) {
    app.get<{ Params: { store: string } }>('/' + route + '/:store', async (req, reply) => {
      const { store } = req.params
      if (!/^[\w-]{1,80}$/.test(store)) return reply.code(404).send()
      const key = sessionKey(store, req.headers.cookie)
      const session = sessions.get(key)
      const tenant =
        session?.store === store &&
        (await pool.query<Merchant>('SELECT slug,manager FROM tenants WHERE slug=$1', [store])).rows[0]
      const loggedIn = tenant && valid(key, tenant)
      if (route === 'manage' && !loggedIn)
        return reply.redirect('/login/' + store + (session?.store === store ? '?expired' : ''))
      if (route === 'login' && loggedIn) return reply.redirect('/manage/' + store)
      return reply.type('text/html; charset=utf-8').send(page(true, route === 'login'))
    })
  }
  app.post<{ Params: { store: string; action: string }; Body: Request }>(
    '/api/:store/:action',
    async (req, reply) => {
      const { store, action } = req.params,
        r = req.body
      const db = await pool.connect()
      try {
        await db.query('BEGIN')
        const tenant = (
          await db.query<Merchant>('SELECT * FROM tenants WHERE slug=$1 FOR UPDATE', [store])
        ).rows[0]
        // Evaluate the intake timeout after acquiring the tenant lock.
        const now = clock()
        check(tenant && r && typeof r === 'object', 'FORBIDDEN')
        const auth = hash(req.headers.authorization?.replace(/^Bearer /, '') ?? '')
        const key = sessionKey(store, req.headers.cookie)
        const browser = req.headers['x-manager-session'] === '1'
        const studio = ['report', 'publish', 'preview', 'import'].includes(action)
        const role =
          studio || ['rotate', 'login', 'logout'].includes(action)
            ? 'manager'
            : ['submit', 'menu', 'quote', 'track'].includes(action)
              ? 'public'
              : 'host'
        if (action === 'logout') {
          check(browser && valid(key, tenant), 'FORBIDDEN')
        } else if (studio && browser && !req.headers.authorization) {
          check(valid(key, tenant), 'FORBIDDEN')
        } else if (role !== 'public') check(auth === tenant[role], 'FORBIDDEN')
        if (role === 'host') check(r.generation === tenant.generation, 'GENERATION')
        const data =
          action === 'login' || action === 'logout' ? {} : await perform(db, tenant, action, r, now)
        if (role !== 'public' || action === 'submit')
          await db.query('INSERT INTO cloud_audit VALUES($1,$2,$3,$4,$5)', [
            now,
            store,
            action,
            r.id ?? role,
            'ok',
          ])
        await db.query('COMMIT')
        if (action === 'login' || action === 'logout') {
          if (sessions.get(key)?.store === store) sessions.delete(key)
          const value = action === 'login' ? randomUUID() : ''
          if (value) {
            for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id)
            sessions.set(hash(value), { store, manager: tenant.manager, expires: now + 8 * 3600000 })
          }
          reply.header('set-cookie', cookie(store, value))
        }
        return { ok: true, ...data }
      } catch (err) {
        await db.query('ROLLBACK')
        const msg = err instanceof Error && /^[A-Z_]+$/.test(err.message) ? err.message : 'INVALID'
        await db.query('INSERT INTO cloud_audit VALUES($1,$2,$3,$4,$5)', [
          clock(),
          store,
          action,
          typeof r?.id === 'string' ? r.id.slice(0, 100) : '',
          msg,
        ])
        return reply
          .code(msg === 'FORBIDDEN' ? 403 : 409)
          .send({ ok: false, error: msg, ...(err instanceof StudioError ? err.details : {}) })
      } finally {
        db.release()
      }
    },
  )
  return { app, provision }
}

async function perform(db: PoolClient, t: Merchant, action: string, r: Request, now: number) {
  const key = t.slug
  const q = (sql: string, ...args: unknown[]) => db.query(sql, [key, ...args])
  const latest = async () =>
    Number((await q('SELECT COALESCE(max(version),0) v FROM menu_releases WHERE slug=$1')).rows[0].v)
  const read = async (v: number) =>
    (await q('SELECT menu FROM menu_releases WHERE slug=$1 AND version=$2', v)).rows[0]?.menu as
      Menu | undefined
  const releaseInfo = async (v: number) => {
    const row = (await q('SELECT review FROM menu_releases WHERE slug=$1 AND version=$2', v)).rows[0]
    return row?.review as { mode?: string; basis?: string | null } | undefined
  }
  // Once the first release has incorporated the local menu, stack subsequent
  // changes on the latest immutable release, even while POS confirmation is pending.
  const workspace = async (v: number) => {
    const local = !t.active ? t.beat?.baseline : undefined
    const last = v ? await read(v) : undefined
    const initial = !!local && (!v || (await releaseInfo(v))?.basis !== local.key)
    return {
      basis: local?.key ?? null,
      menu: initial ? local.menu : last,
      initial,
      ...(initial && last ? { pending: last } : {}),
    }
  }
  if (action === 'rotate') {
    check(token(r.secret) && hash(r.secret) !== t.manager)
    await q(
      'UPDATE tenants SET host=$2,generation=generation+1,heartbeat=0,beat=NULL WHERE slug=$1',
      hash(r.secret),
    )
    return { generation: t.generation + 1 }
  }
  if (action === 'report') {
    const version = await latest()
    const row = (
      await q(
        "SELECT COALESCE(sum((body->>'net')::bigint),0) net,count(*) n FROM copies WHERE slug=$1 AND seq<=$2",
        t.through,
      )
    ).rows[0]
    return {
      net: Number(row.net),
      count: Number(row.n),
      through: t.through,
      active: t.active,
      generation: t.generation,
      version,
      workspace: await workspace(version),
      history: (await q('SELECT version,reason FROM menu_releases WHERE slug=$1 ORDER BY version DESC'))
        .rows,
    }
  }
  if (action === 'import') {
    if (r.mode === undefined) return draft(r.source, r.format)
    const menu = changeset(r.source, r.format)
    check(Array.isArray(menu?.products), 'INVALID_MENU')
    return {
      menu,
      source: r.format,
      issues: [],
      review: menu.products.map((p, i) => ({
        line: i + 1,
        code: p.code,
        confidence: r.format === 'mock' ? 'low' : 'manual',
      })),
    }
  }
  if (action === 'publish' || action === 'preview') {
    const v = await latest()
    if ((action === 'publish' || r.base !== undefined) && r.base !== v)
      throw new StudioError('STALE', { latest: v })
    if (action === 'publish') {
      check(label(r.reason, 160), 'REASON_REQUIRED')
      check(r.approved === true, 'APPROVAL_REQUIRED')
    }
    if (r.rollback) check(integer(r.rollback) && r.rollback <= v, 'ROLLBACK_NOT_FOUND')
    const w = await workspace(v)
    if ((r.basis ?? null) !== w.basis) throw new StudioError('STALE_BASIS', { latest: v })
    const mode = r.mode ?? 'merge'
    if (!r.rollback && mode === 'replace' && action === 'publish')
      check(r.replaceConfirmed === true, 'REPLACE_REQUIRED')
    const menu = r.rollback ? await read(r.rollback) : compose(w.menu, r.menu, mode)
    check(menu, r.rollback ? 'ROLLBACK_NOT_FOUND' : 'INVALID_MENU')
    const issues = validate(menu)
    if (issues.length) throw new StudioError('INVALID_MENU', { issues: issues.slice(0, 6) })
    const review = trial(menu, r.samples)
    if (action === 'preview')
      return { issues, results: review, menu, changes: differences(w.menu, menu) }
    const mismatch = review.find((x) => x.content === 'different' || x.amountCheck === 'different')
    if (mismatch) throw new StudioError('SAMPLE_MISMATCH', { line: mismatch.line, code: mismatch.code })
    await q(
      'INSERT INTO menu_releases VALUES($1,$2,$3,$4,$5)',
      v + 1,
      menu,
      r.reason,
      JSON.stringify({ samples: review, mode: r.rollback ? 'rollback' : mode, basis: w.basis }),
    )
    return { version: v + 1 }
  }
  if (action === 'hostStatus' || action === 'hostPreview' || action === 'hostMenu') {
    const version = await latest()
    if (action === 'hostStatus') {
      const release = (await q('SELECT reason FROM menu_releases WHERE slug=$1 AND version=$2', version))
        .rows[0]
      return { version, reason: release?.reason ?? null }
    }
    check(version > 0 && r.version === version, 'STALE_MENU')
    const menu = await read(version)
    check(menu, 'DAMAGED')
    const meta = await releaseInfo(version)
    const previous =
      r.previous && integer(r.previous) && r.previous < version ? await read(r.previous) : undefined
    if (action === 'hostPreview')
      return {
        version,
        ...(r.previous !== undefined
          ? {
              mode: !previous && !meta?.basis ? 'replace' : (meta?.mode ?? 'replace'),
              changes: differences(previous ?? t.beat?.baseline?.menu, menu).map((c) => ({
                ...c,
                station: menu.products.find((p) => p.code === c.code)?.station,
              })),
            }
          : {}),
        products: menu.products
          .filter((p) => !p.archived)
          .map(({ code, zh, en, base }) => ({ code, zh, en, base })),
      }
    return {
      version,
      menu,
      digest: hash(JSON.stringify(menu)),
      ...(meta?.mode === 'merge'
        ? { expected: previous ? hash(JSON.stringify(previous)) : meta.basis }
        : {}),
    }
  }
  if (action === 'sync') {
    check(Array.isArray(r.events) && r.events.length <= 500)
    for (const e of r.events) {
      check(integer(e.seq) && e.seq > 0 && label(e.id, 128) && Number.isSafeInteger(e.net))
      const result = await q(
        'INSERT INTO copies VALUES($1,$2,$3,$4) ON CONFLICT(slug,seq) DO UPDATE SET body=excluded.body WHERE copies.body=excluded.body AND copies.id=excluded.id',
        e.seq,
        e.id,
        e,
      )
      check(result.rowCount, 'CONFLICT')
    }
    const rows = await q('SELECT seq FROM copies WHERE slug=$1 AND seq>$2 ORDER BY seq', t.through)
    for (const row of rows.rows) {
      if (row.seq !== t.through + 1) break
      t.through++
    }
    await q('UPDATE tenants SET through=$2 WHERE slug=$1', t.through)
    if (r.eventsOnly === true) return { through: t.through }
    // Updated stores request the digest of the menu they are serving, never the latest menu body.
    if (r.version !== undefined) {
      check(integer(r.version) && r.version >= 0)
      const current = r.version ? await read(r.version) : undefined
      return { through: t.through, digest: current ? hash(JSON.stringify(current)) : null }
    }
    const version = await latest(),
      menu = await read(version)
    return { through: t.through, version, menu, digest: menu ? hash(JSON.stringify(menu)) : null }
  }
  if (action === 'heartbeat' && r.remaining === undefined) {
    check(integer(r.version) && typeof r.paused === 'boolean')
    // Closing must remain possible even when the local menu no longer matches.
    if (!r.paused)
      check(
        t.beat?.digest && t.active === r.version && t.beat.version === r.version,
        'INVENTORY_REQUIRED',
      )
    const beat = t.beat && { ...t.beat, paused: r.paused }
    await q('UPDATE tenants SET beat=$2,heartbeat=$3 WHERE slug=$1', beat, now)
    return { active: t.active, open: accepting(beat, now, now) }
  }
  // Older hosts sent inventory in the heartbeat itself.
  if (action === 'inventory' || action === 'heartbeat') {
    const { remaining, overrides, settings, delivery, version } = r
    check(integer(version) && version >= t.active, 'STALE_MENU')
    const current = version ? await read(version) : undefined
    check(!version || current, 'STALE_MENU')
    check(
      Array.isArray(overrides) &&
        remaining &&
        typeof remaining === 'object' &&
        !Array.isArray(remaining) &&
        Object.values(remaining).every(integer) &&
        Array.isArray(delivery?.zips) &&
        integer(delivery.minimum) &&
        integer(delivery.fee),
    )
    const snapshot = { remaining, overrides, ...(settings ? { settings } : {}), delivery, version }
    if (action === 'inventory') {
      const digest = current ? hash(JSON.stringify(current)) : null
      check(r.digest === digest, 'DAMAGED')
      // Receiving a new menu or the first standalone inventory requires a fresh heartbeat.
      const paused = !t.beat?.digest || version !== t.active || t.beat.paused
      const baseline = !version ? r.baseline : undefined
      if (baseline)
        check(
          validMenuShape(baseline.menu) && baseline.key === hash(JSON.stringify(baseline.menu)),
          'INVALID_MENU',
        )
      const beat = { ...snapshot, digest, paused, ...(baseline ? { baseline } : {}) }
      await q('UPDATE tenants SET active=$2,beat=$3 WHERE slug=$1', version, beat)
      return { active: version, open: accepting(beat, t.heartbeat, now) }
    }
    check(typeof r.paused === 'boolean')
    const beat = { ...snapshot, paused: r.paused }
    await q('UPDATE tenants SET active=$2,beat=$3,heartbeat=$4 WHERE slug=$1', version, beat, now)
    return { active: version, open: accepting(beat, now, now) }
  }
  const beat = t.beat,
    menu = await read(t.active)
  const open = !!menu && accepting(beat, t.heartbeat, now)
  // Pending web orders reserve only the web projection. The Store Core
  // independently verifies and debits actual portions during acceptance.
  const available = { ...beat?.remaining }
  if (beat && ['menu', 'quote', 'submit', 'authorize'].includes(action)) {
    const reserved = await q(
      "SELECT ticket FROM web_orders WHERE slug=$1 AND id<>$2 AND (ticket->>'status'='authorized' OR (ticket->>'status'='pending' AND (ticket->>'created')::float8+120000>$3))",
      action === 'authorize' ? r.id : '',
      now,
    )
    for (const row of reserved.rows)
      for (const [pool, units] of (row.ticket as Ticket).reservations ?? []) {
        if (Object.hasOwn(available, pool)) available[pool] = Math.max(0, available[pool]! - units)
      }
  }
  const offers = (due: string) =>
    menu && beat
      ? compile(
          { ...menu, zone: beat.settings?.zone ?? menu.zone },
          due,
          'web',
          beat.overrides,
          t.active,
          available,
          beat.settings,
        )
      : []
  const validDue = (due: string) => {
    check(
      typeof due === 'string' &&
        new Date(due).toISOString() === due &&
        Date.parse(due) > now &&
        Date.parse(due) <= now + 7 * 86400000,
      'TIME',
    )
  }
  if (action === 'menu') {
    validDue(r.due)
    return {
      version: t.active,
      open,
      lab: t.lab,
      zone: beat?.settings?.zone ?? menu?.zone,
      hours: beat?.settings?.webHours ?? menu?.webHours,
      delivery: beat?.delivery,
      offers: offers(r.due).map(({ code, en, zh, base, blocked, groups }) => ({
        code,
        en,
        zh,
        base,
        blocked,
        groups,
      })),
    }
  }
  const quote = (data: Pick<Request, 'due' | 'version' | 'lines'> & { zip?: string }) => {
    // Authorization revalidates an existing ticket, including stock, price and service window.
    check(beat && (open || action === 'authorize'), 'PAUSED')
    validDue(data.due)
    check(data.version === t.active, 'STALE')
    check(Array.isArray(data.lines) && data.lines.length > 0 && data.lines.length <= 50)
    const items = offers(data.due)
    const demand = new Map<string, number>()
    const amounts = data.lines.map((line) => {
      const snapshot = calculate(items, line)
      const product = items.find((o) => o.code === line.code)!
      const pools = snapshot.choices.flatMap((c) => (c.pool ? [c.pool] : []))
      if (!pools.length && product.pool)
        pools.push(...Array<string>(product.units ?? 1).fill(product.pool))
      for (const pool of pools) {
        const n = 1 + (demand.get(pool) ?? 0)
        check(!Object.hasOwn(available, pool) || n <= available[pool]!, 'STOCK')
        demand.set(pool, n)
      }
      return snapshot.total
    })
    const subtotal = amounts.reduce((a, b) => a + b, 0)
    if (data.zip)
      check(beat.delivery.zips.includes(data.zip) && subtotal >= beat.delivery.minimum, 'DELIVERY')
    const fee = data.zip ? beat.delivery.fee : 0
    return { amounts, subtotal, fee, total: subtotal + fee, reservations: [...demand] }
  }
  if (action === 'quote') {
    const { amounts, subtotal, fee, total } = quote(r)
    return { amounts, subtotal, fee, total }
  }
  await q(
    "UPDATE web_orders SET ticket=ticket||jsonb_build_object('status','expired','updated',$2::float8,'payment',CASE WHEN ticket->>'payment'='hold' THEN 'released' ELSE 'arrival' END) WHERE slug=$1 AND ticket->>'status'='pending' AND (ticket->>'created')::float8+120000<=$2",
    now,
  )
  if (action === 'inbox')
    return {
      orders: (
        await q(
          "SELECT ticket FROM web_orders WHERE slug=$1 AND ticket->>'status' IN ('pending','authorized','accepted','ready') ORDER BY ticket->>'created'",
        )
      ).rows.map((x) => x.ticket),
    }
  check(token(r.id))
  const row = (await q('SELECT * FROM web_orders WHERE slug=$1 AND id=$2', r.id)).rows[0]
  if (action === 'track' || action === 'submit') {
    check(token(r.secret) && (!row || row.secret === hash(r.secret)), 'FORBIDDEN')
    if (action === 'track') {
      check(row, 'FORBIDDEN')
      return publicView(row.ticket)
    }
    if (row) {
      check(row.fingerprint === fingerprint(r), 'CONFLICT')
      return publicView(row.ticket)
    }
    const { total, fee, reservations } = quote(r)
    check(
      total === r.total &&
        label(r.name, 40) &&
        r.name.replace(/\D/g, '').length <= 4 &&
        typeof r.prepaid === 'boolean' &&
        (!r.prepaid || t.lab) &&
        (!r.zip || label(r.address, 120)),
    )
    const ticket: Ticket = {
      reservations,
      id: r.id,
      name: r.name,
      due: r.due,
      lines: r.lines.map(({ code, choices }) => ({ code, choices, revision: t.active })),
      total,
      version: t.active,
      prepaid: r.prepaid,
      created: now,
      updated: now,
      status: 'pending',
      payment: r.prepaid ? 'hold' : 'arrival',
      ...(r.zip ? { delivery: { zip: r.zip, address: r.address, fee } } : {}),
    }
    await q(
      'INSERT INTO web_orders VALUES($1,$2,$3,$4,$5)',
      r.id,
      hash(r.secret),
      fingerprint(r),
      ticket,
    )
    return publicView(ticket)
  }
  check(row, 'NOT_FOUND')
  const order: Ticket = row.ticket
  if (action === 'progress') {
    check(order.orderId && r.orderId === order.orderId, 'CONFLICT')
    check(['ready', 'collected'].includes(r.progress))
    if (order.status === r.progress || order.status === 'collected')
      return { status: order.status, order }
    check(order.status === 'accepted' || order.status === 'ready', 'INVALID_STATE')
  }
  if (action === 'finish' && order.orderId)
    check(order.orderId === r.orderId && order.pickup === r.pickup, 'CONFLICT')
  if (action === 'authorize' && order.status === 'pending') {
    check(quote({ ...order, zip: order.delivery?.zip ?? '' }).total === order.total, 'REQUOTE')
    order.status = 'authorized'
  } else if (
    action === 'reject' &&
    ['pending', 'authorized'].includes(order.status) &&
    ['arrival', 'hold'].includes(order.payment)
  ) {
    check(label(r.reason, 120))
    order.status = 'rejected'
    order.reason = r.reason
    if (order.prepaid) order.payment = 'released'
  } else if (
    action === 'finish' &&
    order.status === 'authorized' &&
    ['arrival', 'hold'].includes(order.payment)
  ) {
    check(label(r.orderId, 100) && integer(r.pickup))
    order.status = 'accepted'
    order.orderId = r.orderId
    order.pickup = r.pickup
    if (order.prepaid) order.payment = 'captured'
  } else if (action === 'progress') {
    order.status = r.progress
  } else if (
    action === 'captureFault' &&
    t.lab &&
    order.prepaid &&
    order.status === 'authorized' &&
    order.payment === 'hold'
  ) {
    order.payment = 'chargedUnknown'
  } else if (action === 'refundFault' && order.payment === 'chargedUnknown') {
    order.payment = 'refundPending'
  } else if (action === 'refundConfirmed' && order.payment === 'refundPending') {
    order.payment = 'refunded'
    order.status = 'rejected'
    order.reason = 'Refunded'
  } else {
    check(
      ['authorize', 'reject', 'finish', 'progress', 'lookup', 'refundConfirmed'].includes(action),
      'INVALID',
    )
    return { status: order.status, order }
  }
  order.updated = now
  await q('UPDATE web_orders SET ticket=$3 WHERE slug=$1 AND id=$2', r.id, order)
  return { status: order.status, order }
}
