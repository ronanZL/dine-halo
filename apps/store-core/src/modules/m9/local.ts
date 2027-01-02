import { createHash, randomUUID } from 'node:crypto'
import { previewConfig, readConfig, publishConfig } from '../kitchen/index.ts'
import { sql } from 'kysely'
import { type EmployeeRole, validEmployeeCommand } from '@dinehalo/contracts'
import { demoMenu, type Offer, type Menu } from '@dinehalo/pricing'
import type { DB, Tx } from '../../platform/schema.ts'
import { catalog, manage } from '../menu/index.ts'
import { activeSettings } from '../settings/index.ts'
import { deliveryConfig, type acceptWeb } from '../m10/index.ts'

export type Context = {
  actor: string
  terminal: string
  role: EmployeeRole
  requestId: string
  verify?: (tx: Tx) => Promise<void>
}
export type Web = Parameters<typeof acceptWeb>[1] & { status: string; version: number; payment: string }
export type State = {
  bound: string | null
  ack: number
  active: number
  revision: number
  enabled: number
}
export type Local = { id: string; digest: string; orderId: string | null; pickup: number | null }
export const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
export function must(x: unknown, why = 'INVALID'): asserts x {
  if (!x) throw Error(why)
}
export async function state(db: DB | Tx) {
  return (await sql<State>`SELECT * FROM m9_store`.execute(db)).rows[0]!
}
export function log(db: DB | Tx, c: Context, action: string, target: string, result: string) {
  return sql`INSERT INTO m9_audit(request,actor,terminal,action,target,at,result) VALUES(${c.requestId},${c.actor},${c.terminal},${action},${target},${new Date().toISOString()},${result})`.execute(
    db,
  )
}
export function cloud() {
  const {
    DINEHALO_CLOUD_STORE: store,
    DINEHALO_CLOUD_TOKEN: token,
    DINEHALO_CLOUD_URL: url,
  } = process.env
  const generation = Number(process.env.DINEHALO_CLOUD_GENERATION ?? 1)
  must(store && token && url, 'UNBOUND')
  must(
    /^[\w-]{1,80}$/.test(store) &&
      /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url) &&
      Number(url.split(':').at(-1)) > 0 &&
      Number(url.split(':').at(-1)) <= 65535 &&
      Number.isSafeInteger(generation) &&
      generation > 0,
    'CLOUD_CONFIG',
  )
  async function call<T>(action: string, payload: object = {}): Promise<T> {
    const response = await fetch(url + '/api/' + store + '/' + action, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({ ...payload, generation }),
      signal: AbortSignal.timeout(1500),
    })
    const data = (await response.json()) as { ok: boolean; error?: string }
    must(response.ok && data.ok, data.error ?? 'OFFLINE')
    return data as T
  }
  return { store, call }
}
export type Serial = <T>(fn: () => Promise<T>) => Promise<T>
// Read the outbox while the worker owns the connection. Only the returned network step runs outside its queue.
export async function stageUpload(db: DB, manual?: Context) {
  if (!process.env.DINEHALO_CLOUD_URL) return
  const local = await state(db)
  if (!manual && !local.bound) return
  const { store, call } = cloud()
  must(!local.bound || local.bound === store, 'BOUND')
  if (
    (await sql`SELECT 1 FROM m12_config WHERE key='maintenance' AND value!=''`.execute(db)).rows.length
  )
    throw Error('MAINTENANCE')
  const events = (
    await sql<{
      seq: number
    }>`SELECT * FROM m9_events WHERE seq>${local.ack} ORDER BY seq LIMIT 500`.execute(db)
  ).rows
  if (!events.length && local.bound) return
  return async () => {
    const { through } = await call<{ through: number }>('sync', { events, eventsOnly: true })
    must(
      Number.isSafeInteger(through) &&
        (events.length ? through > local.ack : through === local.ack) &&
        through <= (events.at(-1)?.seq ?? local.ack),
      'WATERMARK',
    )
    return async () => {
      await db.transaction().execute(async (tx) => {
        const updated =
          await sql`UPDATE m9_store SET ack=${through}, bound=${store} WHERE bound IS ${local.bound} AND ack=${local.ack}`.execute(
            tx,
          )
        must(updated.numAffectedRows, 'WATERMARK')
        await log(
          tx,
          manual ?? { actor: 'system', terminal: 'Store Core', role: 'owner', requestId: randomUUID() },
          'upload',
          String(through),
          'synced',
        )
      })
    }
  }
}
// Pre-version Pine Garden stores have seven offers, not the nine demo templates.
// Keep the original all-day availability and the actual stock links.
async function initialMenu(tx: Tx, latest?: Menu): Promise<Menu> {
  if (latest)
    return {
      ...latest,
      products: latest.products.map((p) => (p.station === undefined ? { ...p, station: '热档' } : p)),
    }
  const { zone, cutoff } = await tx
    .selectFrom('stores')
    .select(['zone', 'cutoff'])
    .executeTakeFirstOrThrow()
  const rows = await tx
    .selectFrom('menu')
    .leftJoin('stock_links', 'stock_links.code', 'menu.code')
    .select(['offer', 'pool_id'])
    .orderBy('menu.code')
    .execute()
  const defaults = demoMenu()
  const products = rows.map((row) => {
    const { code, zh, en, base } = JSON.parse(row.offer) as Offer
    const seed = defaults.products.find((p) => p.code === code)
    must(seed && row.pool_id, 'INVALID_MENU')
    return { ...seed, zh, en, base, pool: row.pool_id, station: '热档', lunchOnly: false }
  })
  return { ...defaults, zone, cutoff, products }
}
export async function applyMenu(db: DB, c: Context, version: number, serial: Serial) {
  const { call, store } = cloud()
  const local = await serial(() => state(db))
  must(local.bound === store, 'BOUND')
  must(version > local.active, 'STALE_MENU')
  const data = await call<{ version: number; digest: string; menu: Menu; expected?: string }>(
    'hostMenu',
    { version, previous: local.active },
  )
  must(data.version === version, 'STALE_MENU')
  const menu = data.menu
  must(menu && hash(menu) === data.digest, 'DAMAGED')
  await serial(() =>
    db.transaction().execute(async (tx) => {
      const latest = await state(tx)
      must(latest.bound === store && latest.active === local.active, 'STALE_MENU')
      await c.verify?.(tx)
      const cat = await catalog(tx)
      must(!cat.draft, 'LOCAL_DRAFT')
      if (data.expected) {
        const previous = cat.history.at(-1)
        const current = local.active ? previous : await initialMenu(tx, previous)
        must(current && hash(current) === data.expected, 'LOCAL_CHANGED')
      }
      const command = {
        commandId: randomUUID(),
        terminal: c.terminal,
        actor: c.actor,
        kind: 'activate',
        approvedBy: c.actor,
        reason: 'Cloud release ' + data.version,
        menu,
        revision: cat.revision,
        draftVersion: 0,
      } as const
      must(validEmployeeCommand(command), 'INVALID_MENU')
      await manage(tx, command, new Date().toISOString())
      const { config, version: kitchenVersion } = await readConfig(tx)
      const routes = await previewConfig(tx, config)
      // Only fill completely unrouted new items. Never shadow a local route,
      // resolve ambiguous rules or create a physical station from a cloud label.
      const missing = new Set(routes.filter((r) => r.issue).map((r) => r.productId))
      for (const productId of missing) {
        const station = menu.products.find((p) => p.id === productId)?.station
        must(
          station &&
            config.stations.some((s) => s.id === station) &&
            !cat.history
              .at(-1)
              ?.products.some((p) => p.id === productId && !p.archived && !p.storeOff) &&
            routes
              .filter((r) => r.productId === productId)
              .every((r) => r.issue === 'missing' && !r.ruleIds.length) &&
            config.rules.length < 2000,
          'KITCHEN_ROUTE',
        )
        config.rules.push({ id: randomUUID(), productId, station })
      }
      if (missing.size) await publishConfig(tx, config, kitchenVersion)
      await sql`UPDATE m9_store SET active=${data.version},revision=${cat.revision + 1}`.execute(tx)
      await log(tx, c, 'activate', String(data.version), data.digest)
    }),
  )
}
export async function inventory(tx: Tx) {
  const current = await state(tx)
  const menu = await tx
    .selectFrom('menu_versions')
    .select('body')
    .orderBy('revision', 'desc')
    .executeTakeFirst()
  const controls = await tx.selectFrom('controls').select('body').executeTakeFirstOrThrow()
  const pools = await tx
    .selectFrom('stock_pools')
    .select(['id', 'remaining'])
    .where('mode', '!=', 'unlimited')
    .orderBy('id')
    .execute()
  const settings = (await activeSettings(tx))?.data
  const foundation = current.active
    ? undefined
    : await initialMenu(tx, menu ? JSON.parse(menu.body) : undefined)
  return {
    ...(foundation ? { baseline: { menu: foundation, key: hash(foundation) } } : {}),
    digest: current.active && menu ? hash(JSON.parse(menu.body)) : null,
    version: current.active,
    delivery: await deliveryConfig(tx),
    settings: settings ? { ...settings, address: '', phone: '', logo: '' } : undefined,
    overrides: JSON.parse(controls.body),
    remaining: Object.fromEntries(pools.map((p) => [p.id, p.remaining])),
  }
}
