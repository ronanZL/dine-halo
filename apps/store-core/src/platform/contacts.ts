import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import {
  normalizePhone,
  type ContactRequest,
  type ContactResult,
  type Reservation,
} from '@dinehalo/contracts'
import type { OrderId } from '@dinehalo/domain-primitives'
import type { DB, Tx } from './schema.ts'
import { canApprove } from '../modules/staff/index.ts'
import { requireRule, Rejected } from './errors.ts'

// One Store Core database per worker. No file operations during a business transaction.
let key: Buffer | undefined
const days = Number(process.env.CONTACT_RETENTION_DAYS ?? 30)
export async function initContacts(db: DB, path: string) {
  if (!Number.isInteger(days) || days < 0 || days > 3650) throw Error('Invalid CONTACT_RETENTION_DAYS')
  const marker = await db.selectFrom('contact_store').selectAll().executeTakeFirst()
  const file = path + '.contact-key'
  try {
    if (!marker && !existsSync(file)) writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 })
    key = readFileSync(file)
    if (key.length !== 32) throw Error()
    if (!marker)
      await db
        .insertInto('contact_store')
        .values({ id: 1, check_value: encrypt('contact', 'check') })
        .execute()
    else if (decrypt(marker.check_value, 'check') !== 'contact') throw Error()
  } catch {
    key = undefined
  }
}
export function contactsEnabled() {
  return !!key
}
export function encrypt(value: string, scope: string) {
  requireRule(key, 'CONTACT_UNAVAILABLE')
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(Buffer.from(scope))
  const body = Buffer.concat([c.update(value, 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')
}
export function decrypt(cipher: string, scope: string) {
  requireRule(key, 'CONTACT_UNAVAILABLE')
  try {
    const buf = Buffer.from(cipher, 'base64url')
    if (buf.toString('base64url') !== cipher) throw Error()
    const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
    d.setAAD(Buffer.from(scope))
    d.setAuthTag(buf.subarray(12, 28))
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')
  } catch {
    throw new Rejected(scope === 'draft' ? 'CONTACT_INVALID' : 'CONTACT_UNAVAILABLE')
  }
}
export function readDraft(r: Reservation | undefined) {
  if (!r?.token) return null
  requireRule(!r.keepContact, 'CONTACT_INVALID')
  const [phone, until] = decrypt(r.token, 'draft').split(':')
  requireRule(phone && normalizePhone(phone) === phone && Number(until) > Date.now(), 'CONTACT_INVALID')
  return phone
}
export async function saveContact(
  tx: Tx,
  id: OrderId,
  r: Reservation | undefined,
  phone: string | null,
) {
  if (r?.keepContact) {
    const prior = await tx
      .selectFrom('contacts')
      .select('order_id')
      .where('order_id', '=', id)
      .executeTakeFirst()
    requireRule(prior, 'CONTACT_REQUIRED')
    return
  }
  requireRule(phone || r?.source !== 'phone', 'CONTACT_REQUIRED')
  await tx.deleteFrom('contacts').where('order_id', '=', id).execute()
  if (phone)
    await tx
      .insertInto('contacts')
      .values({ order_id: id, cipher: encrypt(phone, id), ended: null })
      .execute()
}
export async function endContact(tx: Tx, id: OrderId, at: string) {
  await tx
    .updateTable('contacts')
    .set({ ended: at })
    .where('order_id', '=', id)
    .where('ended', 'is', null)
    .execute()
}
export async function purge(db: DB) {
  const limit = new Date(Date.now() - days * 86400000).toISOString()
  const expired = db.selectFrom('contacts').select('order_id').where('ended', '<=', limit)
  if (!(await expired.executeTakeFirst())) return
  await db.transaction().execute(async (tx) => {
    await tx.updateTable('pickups').set({ tail: null }).where('order_id', 'in', expired).execute()
    await tx.deleteFrom('contacts').where('ended', '<=', limit).execute()
  })
}
export async function accessContact(
  db: DB,
  c: ContactRequest,
  requestId: string,
  beforeReveal?: (tx: Tx) => Promise<void>,
): Promise<ContactResult> {
  const at = new Date().toISOString()
  const event = {
    at,
    actor: 'actor' in c ? c.actor : 'Demo Lin',
    terminal: c.terminal,
    kind: 'contact' as const,
    command_id: requestId,
    request_id: requestId,
    entity_id: 'orderId' in c ? c.orderId : 'contact-search',
  }
  try {
    if ('phone' in c) {
      const phone = normalizePhone(c.phone)
      requireRule(phone, 'CONTACT_INVALID')
      if (c.action === 'seal') return { token: encrypt(phone + ':' + (Date.now() + 86400000), 'draft') }
      requireRule(key, 'CONTACT_UNAVAILABLE')
      return await db.transaction().execute(async (tx) => {
        const rows = await tx
          .selectFrom('contacts as c')
          .innerJoin('pickups as p', 'p.order_id', 'c.order_id')
          .select(['c.order_id', 'c.cipher'])
          .where('p.tail', '=', phone.slice(-4))
          .where('c.ended', 'is', null)
          .execute()
        const ids = rows.filter((r) => decrypt(r.cipher, r.order_id) === phone).map((r) => r.order_id)
        await tx
          .insertInto('audit')
          .values({ ...event, day_id: null, detail: '精确查找待取号码', outcome: 'success' })
          .execute()
        return { ids }
      })
    }
    return await db.transaction().execute(async (tx) => {
      requireRule(
        c.approvedBy && (await canApprove(tx, 'actor' in c ? c.actor : undefined, c.approvedBy)),
        'APPROVAL_REQUIRED',
      )
      const row = await tx
        .selectFrom('contacts as c')
        .innerJoin('orders as o', 'o.id', 'c.order_id')
        .innerJoin('sessions as s', 's.id', 'o.session_id')
        .select(['c.cipher', 'o.version', 's.day_id'])
        .where('c.order_id', '=', c.orderId as OrderId)
        .executeTakeFirst()
      requireRule(row, 'CONTACT_UNAVAILABLE')
      requireRule(row.version === c.version, 'VERSION_CONFLICT')
      await beforeReveal?.(tx)
      const phone = decrypt(row.cipher, c.orderId)
      await tx
        .insertInto('audit')
        .values({
          ...event,
          day_id: row.day_id,
          detail: (c.action === 'view' ? '查看号码' : '请求复制号码') + ' · ' + c.approvedBy,
          outcome: 'success',
        })
        .execute()
      return { phone }
    })
  } catch (e) {
    const error = e instanceof Rejected ? e.code : 'INTERNAL'
    if (c.action !== 'seal')
      await db
        .insertInto('audit')
        .values({ ...event, day_id: null, outcome: 'failure', detail: error })
        .execute()
    return { error }
  }
}
