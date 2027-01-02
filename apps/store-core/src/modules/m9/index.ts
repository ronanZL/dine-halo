import { Type as T } from 'typebox'
import { Value } from 'typebox/value'
import { sql } from 'kysely'
import type { DB } from '../../platform/schema.ts'
import {
  type Context,
  type Serial,
  cloud,
  state,
  must,
  log,
  hash,
  stageUpload,
  applyMenu,
  inventory,
} from './local.ts'
import { pull, fulfill, decide } from './orders.ts'
export { stageUpload } from './local.ts'

const schema = T.Union([
  T.Object(
    {
      action: T.Union(
        ['alerts', 'orders', 'snapshot', 'status', 'connect', 'retry', 'sync'].map((v) => T.Literal(v)),
      ),
    },
    { additionalProperties: false },
  ),
  T.Object(
    {
      action: T.Literal('toggle'),
      enabled: T.Boolean(),
      commandId: T.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' }),
    },
    { additionalProperties: false },
  ),
  T.Object(
    {
      action: T.Union([T.Literal('previewMenu'), T.Literal('applyMenu')]),
      version: T.Integer({ minimum: 1 }),
    },
    { additionalProperties: false },
  ),
  T.Object(
    {
      action: T.Union(
        ['accept', 'reject', 'captureFault', 'refundFault', 'refundConfirmed'].map((v) => T.Literal(v)),
      ),
      id: T.String({ pattern: '^[a-zA-Z0-9_-]{24,100}$' }),
      reason: T.Optional(T.String({ minLength: 1, maxLength: 120 })),
    },
    { additionalProperties: false },
  ),
])
const previewProducts = T.Array(
  T.Object(
    { code: T.String(), zh: T.String(), en: T.String(), base: T.Integer({ minimum: 0 }) },
    { additionalProperties: false },
  ),
)
function errorCode(e: unknown) {
  return e instanceof Error && /^[A-Z_]+$/.test(e.message) ? e.message : 'OFFLINE'
}
const intervals = {
  upload: 15000,
  inbox: 5000,
  heartbeat: 15000,
  menu: 60000,
  inventory: 30000,
  fulfill: 5000,
}
type Task = keyof typeof intervals
const tasks = Object.keys(intervals) as Task[]
const inline: Serial = (fn) => fn()

// Only short database steps enter the worker's serial queue. Network promises never own it.
export function createSync(db: DB, serial: Serial = inline) {
  let stopped = false,
    open = false,
    lastHeartbeat: number | null = null,
    stockVersion = -1,
    stockHash = ''
  let latest: number | null = null,
    reason: string | null = null
  let items: Awaited<ReturnType<typeof pull>> = []
  const issues = new Map<Task, string>()
  const running = new Map<Task, Promise<void>>()
  const decisions = new Set<string>()
  const timers: ReturnType<typeof setInterval>[] = []
  let changeTimer: ReturnType<typeof setTimeout> | undefined
  async function local() {
    const row = await state(db)
    const maintenance =
      (await sql`SELECT 1 FROM m12_config WHERE key='maintenance' AND value!=''`.execute(db)).rows
        .length > 0
    const day = !!(await db
      .selectFrom('days')
      .select('id')
      .where('closed', 'is', null)
      .executeTakeFirst())
    return { ...row, maintenance, day }
  }
  async function execute(task: Task, manual?: Context, changed = false) {
    if (stopped) return
    const s = await serial(local)
    if (!manual && !s.bound && task !== 'menu') return
    if (s.maintenance && task !== 'heartbeat') return
    const { store, call } = cloud()
    must(!s.bound || s.bound === store, 'BOUND')
    switch (task) {
      case 'upload': {
        const send = await serial(() => stageUpload(db, manual))
        if (send) {
          const commit = await send()
          await serial(commit)
        }
        break
      }
      case 'menu': {
        const data = await call<{ version: number; reason?: string }>('hostStatus')
        must(Number.isSafeInteger(data.version) && data.version >= 0)
        latest = data.version
        reason = data.reason ?? null
        break
      }
      case 'inventory': {
        const payload = await serial(() => db.transaction().execute(inventory))
        const key = hash(payload)
        if (changed && key === stockHash && stockVersion === payload.version) return
        await call('inventory', payload)
        stockVersion = payload.version
        stockHash = key
        break
      }
      case 'heartbeat': {
        const paused = !s.enabled || !s.day || s.maintenance || !s.active || s.active !== stockVersion
        // Inventory refreshes that don't change eligibility must not renew the lease.
        if (changed && open === !paused && lastHeartbeat && !issues.has('heartbeat')) return
        const result = await call<{ open: boolean }>('heartbeat', { version: s.active, paused })
        open = !paused && result.open === true
        lastHeartbeat = Date.now()
        break
      }
      case 'inbox':
        items = await pull(db, serial)
        break
      case 'fulfill':
        await fulfill(db, serial)
        break
    }
  }
  function run(task: Task, manual?: Context, changed = false): Promise<void> {
    const active = running.get(task)
    if (active) return active
    const work = execute(task, manual, changed)
      .then(() => {
        issues.delete(task)
      })
      .catch((e) => {
        issues.set(task, errorCode(e))
        if (task === 'inventory') {
          stockVersion = -1
          stockHash = ''
        }
        throw e
      })
      .finally(() => running.delete(task))
    running.set(task, work)
    return work
  }
  // On a state change, follow any in-flight snapshot with a fresh read, even if the previous send failed.
  async function fresh(task: Task, changed = false) {
    await running.get(task)?.catch(() => {})
    await run(task, undefined, changed).catch(() => {})
  }
  async function refresh(changed = false) {
    await fresh('inventory', changed)
    await fresh('heartbeat', changed)
  }
  async function tick() {
    await Promise.all([
      refresh(),
      ...(['upload', 'menu', 'inbox', 'fulfill'] as const).map((t) => run(t).catch(() => {})),
    ])
  }
  function start() {
    if (!process.env.DINEHALO_CLOUD_URL || timers.length) return
    void tick()
    for (const task of tasks)
      timers.push(
        setInterval(() => {
          void run(task)
            .catch(() => {})
            .then(() => {
              if (task === 'inventory') void fresh('heartbeat', true)
            })
        }, intervals[task]),
      )
  }
  function changed() {
    if (stopped || !timers.length || changeTimer) return
    changeTimer = setTimeout(() => {
      changeTimer = undefined
      void refresh(true)
      void fresh('fulfill')
    }, 150)
  }
  function stop() {
    stopped = true
    timers.forEach(clearInterval)
    clearTimeout(changeTimer)
  }
  async function view(action: string) {
    return serial(async () => {
      const s = await local()
      const available = !!lastHeartbeat && Date.now() - lastHeartbeat <= 60000 && open
      const enabled = !!s.enabled
      const condition = enabled && (!s.day ? 'DAY_CLOSED' : !s.active ? 'MENU_REQUIRED' : null)
      const syncIssue = issues.values().next().value || condition || null
      const summary = {
        ok: true,
        enabled,
        paused: !available,
        pendingOrders: items.length,
        update: !!s.bound && latest !== null && latest > s.active,
      }
      if (action === 'alerts') return summary
      const info = {
        ...summary,
        store: process.env.DINEHALO_CLOUD_STORE ?? null,
        version: s.active,
        through: s.ack,
        syncIssue,
      }
      if (action === 'orders') return { ...info, items }
      const lastSync =
        (
          await sql<{
            at: string
          }>`SELECT at FROM m9_audit WHERE action IN ('upload','connect') AND result='synced' ORDER BY seq DESC LIMIT 1`.execute(
            db,
          )
        ).rows[0]?.at ?? null
      const pending = (
        await sql<{ n: number }>`SELECT count(*) AS n FROM m9_events WHERE seq>${s.ack}`.execute(db)
      ).rows[0]!.n
      return {
        ...info,
        issue:
          issues.get('menu') ??
          (issues.get('inbox') === 'OFFLINE' && issues.get('heartbeat') === 'OFFLINE'
            ? 'OFFLINE'
            : null),
        latest,
        reason,
        lastSync,
        auto: !!s.bound && !s.maintenance && info.store === s.bound,
        bound: s.bound,
        pending,
        lastHeartbeat: lastHeartbeat ? new Date(lastHeartbeat).toISOString() : null,
      }
    })
  }
  async function request(input: unknown, c: Context): Promise<{ status: number; body: unknown }> {
    const {
      action,
      id,
      reason: why,
      version,
      enabled,
      commandId,
    } = (input ?? {}) as {
      action: string
      id: string
      reason?: string
      version: number
      enabled: boolean
      commandId: string
    }
    if (
      !['manager', 'owner'].includes(c.role) &&
      !(c.role === 'cashier' && ['alerts', 'orders', 'sync'].includes(action))
    )
      return { status: 403, body: { ok: false, error: 'FORBIDDEN' } }
    try {
      must(Value.Check(schema, input))
      if (action === 'alerts' || action === 'orders' || action === 'snapshot')
        return { status: 200, body: await view(action) }
      if (action === 'previewMenu') {
        const { store, call } = cloud()
        const s = await serial(local)
        must(!s.bound || s.bound === store, 'BOUND')
        must(version > s.active && version === latest, 'STALE_MENU')
        const data = await call<{
          version: number
          products: unknown
          mode?: string
          changes?: unknown
        }>('hostPreview', { version, previous: s.active })
        must(data.version === version, 'STALE_MENU')
        must(Value.Check(previewProducts, data.products), 'INVALID_MENU')
        const info = await view('status')
        must('latest' in info && version === info.latest && version > info.version, 'STALE_MENU')
        const changes = Value.Check(
          T.Array(
            T.Object({
              code: T.String(),
              kind: T.String(),
              fields: T.Array(T.String()),
              station: T.Optional(T.String()),
            }),
          ),
          data.changes,
        )
          ? data.changes
          : []
        return { status: 200, body: { ...info, products: data.products, mode: data.mode, changes } }
      }
      if (
        action === 'status' ||
        action === 'connect' ||
        action === 'retry' ||
        action === 'toggle' ||
        action === 'applyMenu'
      ) {
        if (action === 'connect') {
          const bound = (await serial(() => state(db))).bound
          await run('upload', c)
          if (!bound) {
            // A timer may have joined before the store was bound and skipped this batch.
            if (!(await serial(() => state(db))).bound) await run('upload', c)
            if (timers.length) void refresh()
          }
        }
        if (action === 'retry') await tick()
        if (action === 'applyMenu') {
          must(!decisions.has('menu'), 'STALE_MENU')
          decisions.add('menu')
          try {
            await applyMenu(db, c, version, serial)
          } finally {
            decisions.delete('menu')
          }
          await refresh()
        }
        if (action === 'toggle') {
          await serial(() =>
            db.transaction().execute(async (tx) => {
              const previous = (
                await sql<{
                  actor: string
                  terminal: string
                  target: string
                }>`SELECT * FROM m9_audit WHERE request=${commandId} AND action='toggle'`.execute(tx)
              ).rows[0]
              const target = enabled ? 'open' : 'paused'
              if (previous) {
                must(
                  previous.actor === c.actor &&
                    previous.terminal === c.terminal &&
                    previous.target === target,
                  'COMMAND_MISMATCH',
                )
                return
              }
              await c.verify?.(tx)
              const s = await state(tx)
              must(s.bound && (!enabled || s.bound === cloud().store), 'BOUND')
              await sql`UPDATE m9_store SET enabled=${Number(enabled)}`.execute(tx)
              await log(tx, { ...c, requestId: commandId }, 'toggle', target, 'saved')
            }),
          )
          if (enabled) await refresh()
          else await fresh('heartbeat')
        }
        if (action === 'status' || action === 'connect' || action === 'applyMenu')
          await run('menu', c).catch(() => {})
        return { status: 200, body: await view('status') }
      }
      must((await serial(() => state(db))).bound === cloud().store, 'BOUND')
      if (action === 'sync') await run('inbox')
      else {
        must(!decisions.has(id), 'CONFLICT')
        decisions.add(id)
        try {
          await decide(db, serial, c, action, id, why)
          if (action === 'accept' || action === 'reject') items = items.filter((row) => row.id !== id)
          if (action === 'accept') {
            changed()
            await fresh('fulfill')
          }
          await fresh('inbox')
        } finally {
          decisions.delete(id)
        }
      }
      return { status: 200, body: await view('orders') }
    } catch (e) {
      const error = errorCode(e)
      await serial(() => log(db, c, 'failed', typeof id === 'string' ? id.slice(0, 100) : '', error))
      return { status: 409, body: { ok: false, error } }
    }
  }
  return { request, start, stop, changed, tick }
}
const direct = new WeakMap<DB, ReturnType<typeof createSync>>()
export function m9(db: DB, input: unknown, c: Context) {
  let sync = direct.get(db)
  if (!sync) {
    sync = createSync(db)
    direct.set(db, sync)
  }
  return sync.request(input, c)
}
