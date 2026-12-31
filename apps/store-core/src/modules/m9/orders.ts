import { sql } from 'kysely'
import type { DB } from '../../platform/schema.ts'
import { acceptWeb } from '../m10/index.ts'
import { catalog } from '../menu/index.ts'
import {
  type Context,
  type Local,
  type Serial,
  type Web,
  cloud,
  state,
  hash,
  must,
  log,
} from './local.ts'

export async function pull(db: DB, serial: Serial) {
  const { call } = cloud()
  const inbox = await call<{ orders: Web[] }>('inbox')
  return serial(() =>
    db.transaction().execute(async (tx) => {
      const items = []
      for (const web of inbox.orders) {
        const id = web.id
        const digest = hash([
          web.name,
          web.due,
          web.version,
          web.total,
          web.lines,
          web.delivery,
          web.prepaid,
        ])
        await sql`INSERT OR IGNORE INTO m9_inbox(id,digest,received) VALUES(${id},${digest},${new Date().toISOString()})`.execute(
          tx,
        )
        const row = (await sql<Local>`SELECT * FROM m9_inbox WHERE id=${id}`.execute(tx)).rows[0]!
        must(row.digest === digest, 'CONFLICT')

        if (!row.orderId)
          items.push({
            id,
            total: web.total,
            due: web.due,
            status: web.status,
            payment: web.payment,
            lines: web.lines,
            delivery: !!web.delivery,
          })
      }
      return items
    }),
  )
}

// The accepted order and pickup timestamps are durable. Only advance sent after the cloud acknowledges.
export async function fulfill(db: DB, serial: Serial) {
  const rows = await serial(
    async () =>
      (
        await sql<Local & { sent: string | null; desired: string }>`
 SELECT i.*, CASE WHEN p.collected IS NOT NULL THEN 'collected' WHEN p.ready IS NOT NULL THEN 'ready' ELSE 'accepted' END desired
 FROM m9_inbox i JOIN pickups p ON p.order_id=i.orderId
 WHERE i.sent IS NULL OR (i.sent='accepted' AND p.ready IS NOT NULL) OR (i.sent='ready' AND p.collected IS NOT NULL)
 ORDER BY i.received`.execute(db)
      ).rows,
  )
  const { call } = cloud()
  let failure: unknown
  for (const { id, orderId, pickup, sent, desired } of rows) {
    try {
      let status = sent
      if (!status) status = (await call<{ status: string }>('finish', { id, orderId, pickup })).status
      if (status !== desired && status !== 'collected' && desired !== 'accepted') {
        status = (await call<{ status: string }>('progress', { id, orderId, progress: desired })).status
      }
      must(
        status === desired || status === 'collected' || (desired === 'accepted' && status === 'ready'),
        'CONFLICT',
      )
      await serial(() => sql`UPDATE m9_inbox SET sent=${status} WHERE id=${id}`.execute(db))
    } catch (e) {
      failure = e
      if (e instanceof TypeError || e instanceof DOMException) break
    }
  }
  if (failure) throw failure
}

export async function decide(
  db: DB,
  serial: Serial,
  c: Context,
  action: string,
  id: string,
  reason?: string,
) {
  const { call, store } = cloud()
  const local = await serial(() => state(db))
  must(store === local.bound && id && /^[\w-]{24,100}$/.test(id))
  const row = (await serial(() => sql<Local>`SELECT * FROM m9_inbox WHERE id=${id}`.execute(db))).rows[0]
  must(row, 'NOT_FOUND')
  if (action === 'accept') {
    if (!row.orderId) {
      const { order: web } = await call<{ order: Web }>('authorize', { id })
      must(
        web.status === 'authorized' &&
          web.version === local.active &&
          Date.parse(web.due) > Date.now() &&
          ['arrival', 'hold'].includes(web.payment),
        'NOT_AUTHORIZED',
      )
      must(
        row.digest ===
          hash([web.name, web.due, web.version, web.total, web.lines, web.delivery, web.prepaid]),
        'CONFLICT',
      )
      await serial(() =>
        db.transaction().execute(async (tx) => {
          await c.verify?.(tx)
          must((await state(tx)).active === web.version, 'STALE_MENU')
          const cat = await catalog(tx)
          const order = await acceptWeb(
            tx,
            {
              id,
              name: web.name,
              due: web.due,
              prepaid: web.prepaid,
              total: web.total,
              lines: web.lines.map((l) => ({ ...l, revision: cat.revision })),
              ...(web.delivery ? { delivery: web.delivery } : {}),
            },
            c,
            new Date().toISOString(),
          )
          await sql`UPDATE m9_inbox SET orderId=${order.orderId},pickup=${order.pickup} WHERE id=${id}`.execute(
            tx,
          )
          await log(tx, c, 'accepted', id, order.orderId)
        }),
      )
    }
  } else {
    must(!row.orderId, 'ALREADY_ACCEPTED')
    if (action === 'reject') must(reason?.trim(), 'REASON_REQUIRED')
    await call(action, { id, reason })
    await serial(() => log(db, c, action, id, 'submitted'))
  }
}
