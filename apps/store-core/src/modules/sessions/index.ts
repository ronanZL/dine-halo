import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { Selectable } from 'kysely'
import {
  defaultDevicePolicy,
  type DevicePolicy,
  type IdentityInput,
  type IdentityError,
  type IdentityResult,
} from '@dinehalo/contracts'
import type { DB, Tx, Schema } from '../../platform/schema.ts'
import {
  checkNewPin,
  emptyPinLimits,
  verifyWithLimit,
  IdentityDenied,
  manageEmployee,
  stationScope,
  type PinLimits,
} from '../identity/index.ts'

export type IdentityJob = {
  kind: 'identity'
  device: string
  token: string
  input: IdentityInput
  commandId: string
}
export type IdentityReply = { result: IdentityResult; secret?: string }
type Success = Extract<IdentityResult, { ok: true }>
const opaque = () => randomBytes(32).toString('base64url')
type Device = Schema['identity_devices']
type Employee = Selectable<Schema['employees']>
const manager = (employee: Pick<Employee, 'role'>) =>
  employee.role === 'manager' || employee.role === 'owner'
type DeviceSettings = PinLimits & {
  station?: 'main' | 'secondary'
  lastSeen?: number
  lastActive?: number
  pairingExpiresAt?: number
  renewedOn?: string
  revoked?: boolean
  policy?: DevicePolicy
  idleSeconds?: number
  sessionSeconds?: number
  issued?: { issuer: string; expires: number; code: string }[]
}
function settings(device: Device): DeviceSettings {
  return JSON.parse(device.limits)
}
export const pairingSeconds = 365 * 24 * 60 * 60
const lifetime = pairingSeconds * 1000
function deadline(info: DeviceSettings) {
  // Older builds recorded lastSeen only. Freeze it before the next anonymous poll.
  return info.pairingExpiresAt ?? (info.lastSeen ? info.lastSeen + lifetime : 0)
}
export function paired(device: Pick<Device, 'limits'>, now: number) {
  const info: DeviceSettings = JSON.parse(device.limits)
  return !info.revoked && deadline(info) > now
}
async function localDate(tx: Tx, now: number) {
  const store = await tx.selectFrom('stores').select('zone').executeTakeFirst()
  return new Date(now).toLocaleDateString('sv-SE', { timeZone: store?.zone ?? 'UTC' })
}
async function renew(tx: Tx, device: Device, now: number, active: boolean) {
  const info = settings(device)
  const date = await localDate(tx, now)
  const due = info.renewedOn !== date
  if (due) {
    info.renewedOn = date
    info.pairingExpiresAt = now + lifetime
  }
  if (active) info.lastActive = now
  if (due || active) {
    device.limits = JSON.stringify(info)
    await tx
      .updateTable('identity_devices')
      .set({ limits: device.limits })
      .where('id', '=', device.id)
      .execute()
  }
  return due
}
function policy(device: Device) {
  return settings(device).policy ?? defaultDevicePolicy('front').policy
}
function idleSeconds(device: Device) {
  return settings(device).idleSeconds ?? 300
}

// All secrets on disk in SQLite are keyed lookups. Keep the per-store key with the backup.
export async function identityKey(db: DB, path: string) {
  const file = path + '.identity-key'
  const config = await db.selectFrom('identity_config').selectAll().executeTakeFirst()
  if (!config && !existsSync(file)) writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 })
  const key = readFileSync(file)
  const hash = (scope: string, value: string) =>
    createHmac('sha256', key)
      .update(scope + '\0' + value)
      .digest('hex')
  const check = hash('identity', 'v1')
  if (key.length !== 32 || (config && config.key_check !== check)) throw Error('Identity key mismatch')
  return { hash, check }
}

// Resolve only full business sessions, using the caller's current transaction.
export async function prepareSessionLookup(db: DB, path: string) {
  const { hash, check } = await identityKey(db, path)
  return async (tx: Tx, cookie: string, token: string, now: number) => {
    if (!cookie || !token) return
    const cfg = await tx.selectFrom('identity_config').select('key_check').executeTakeFirst()
    if (cfg?.key_check !== check) return
    const device = await tx
      .selectFrom('identity_devices')
      .selectAll()
      .where('secret', '=', hash('device', cookie))
      .executeTakeFirst()
    if (!device || !paired(device, now)) return
    const session = await tx
      .selectFrom('identity_sessions')
      .selectAll()
      .where('token', '=', hash('session', token))
      .where('device_id', '=', device.id)
      .where('expires', '>', now)
      .executeTakeFirst()
    if (!session) return
    const actor = await tx
      .selectFrom('employees')
      .selectAll()
      .where('id', '=', session.employee_id)
      .where('active', '=', 1)
      .where('temporary', '=', 0)
      .executeTakeFirst()
    if (actor) return { actor, device, expires: session.expires }
  }
}

export async function initializeIdentity(db: DB, path: string) {
  const { hash, check } = await identityKey(db, path)
  const digest = (pin: string) => hash('pin', pin)
  return async (job: IdentityJob): Promise<IdentityReply> => {
    const { input, device: cookie, token } = job
    const now = Date.now()
    const audit = {
      at: now,
      actor: '',
      device: '',
      action: input.action,
      target: '',
      detail: '',
      success: 1,
    }
    try {
      return await db.transaction().execute(async (tx): Promise<IdentityReply> => {
        const cfg = await tx.selectFrom('identity_config').selectAll().executeTakeFirst()
        if (cfg && cfg.key_check !== check) throw Error('Identity key mismatch')
        const found = cookie
          ? await tx
              .selectFrom('identity_devices')
              .selectAll()
              .where('secret', '=', hash('device', cookie))
              .executeTakeFirst()
          : undefined
        const device = found && paired(found, now) ? found : undefined
        if (device) {
          const info = settings(device)
          if (!info.lastSeen || now - info.lastSeen >= 15000) {
            device.limits = JSON.stringify({ ...info, pairingExpiresAt: deadline(info), lastSeen: now })
            await tx
              .updateTable('identity_devices')
              .set({ limits: device.limits })
              .where('id', '=', device.id)
              .execute()
          }
        }
        audit.device = device?.id ?? ''
        const view: Success = {
          ok: true,
          initialized: !!cfg,
          paired: !!device,
          length: cfg?.length ?? 4,
        }
        let fingerprint: string | undefined
        const finish = async (extra: Partial<Success> = {}, secret?: string): Promise<IdentityReply> => {
          if (input.action !== 'status' && input.action !== 'touch')
            await tx.insertInto('identity_audit').values(audit).execute()
          if (fingerprint)
            await tx
              .insertInto('identity_receipts')
              .values({ id: job.commandId, fingerprint, result: JSON.stringify(view) })
              .execute()
          return { result: { ...view, ...extra }, ...(secret ? { secret } : {}) }
        }
        const deny = async (error: IdentityError, retryAfterMs = 0): Promise<IdentityReply> => {
          await tx
            .insertInto('identity_audit')
            .values({ ...audit, success: 0, detail: error })
            .execute()
          return { result: { ok: false, error, ...(retryAfterMs ? { retryAfterMs } : {}) } }
        }
        const register = async (name: string, extra: Partial<Success> = {}) => {
          const secret = opaque()
          audit.device = randomUUID()
          const secondary = input.action === 'pair'
          await tx
            .insertInto('identity_devices')
            .values({
              id: audit.device,
              name,
              secret: hash('device', secret),
              limits: JSON.stringify({
                ...emptyPinLimits(),
                station: secondary ? 'secondary' : 'main',
                lastSeen: now,
                pairingExpiresAt: now + lifetime,
                renewedOn: await localDate(tx, now),
                ...defaultDevicePolicy(secondary ? 'floor' : 'front'),
              }),
            })
            .execute()
          return finish({ ...extra, paired: true }, secret)
        }
        if (input.action === 'status' && !token) return finish()
        if (input.action === 'setup' || input.action === 'recover') {
          if (input.action === 'setup' && cfg) return deny('CONFLICT')
          if (input.action === 'recover' && (!cfg || hash('recovery', input.code) !== cfg.recovery))
            return deny('FORBIDDEN')
          if (checkNewPin(input.newPin, input.confirm, view.length, () => false) !== 'ok')
            return deny('PIN_INVALID')
          const pin = digest(input.newPin)
          const recoveryCode = opaque()
          const recovery = hash('recovery', recoveryCode)
          if (input.action === 'setup') {
            audit.actor = randomUUID()
            await tx
              .insertInto('identity_config')
              .values({ id: 1, length: 4, key_check: check, recovery })
              .execute()
            await tx
              .insertInto('employees')
              .values({
                id: audit.actor,
                name: input.name.trim(),
                role: 'owner',
                active: 1,
                temporary: 0,
                pin,
              })
              .execute()
            return register('Main POS', { recoveryCode, initialized: true })
          }
          if (
            (await tx.selectFrom('employees').select('id').where('pin', '=', pin).executeTakeFirst()) ||
            (await tx
              .selectFrom('identity_reserved')
              .select('pin')
              .where('pin', '=', pin)
              .where('until_ms', '>', now)
              .executeTakeFirst())
          )
            return deny('PIN_UNAVAILABLE')
          const owner = await tx
            .selectFrom('employees')
            .select('id')
            .where('role', '=', 'owner')
            .executeTakeFirstOrThrow()
          audit.actor = owner.id
          audit.target = owner.id
          await tx.updateTable('identity_config').set({ recovery }).where('id', '=', 1).execute()
          await tx.updateTable('employees').set({ pin }).where('id', '=', owner.id).execute()
          await tx.deleteFrom('identity_sessions').where('employee_id', '=', owner.id).execute()
          await tx.deleteFrom('identity_pairs').where('issuer', '=', owner.id).execute()
          return device ? finish({ recoveryCode }) : register('Recovered POS', { recoveryCode })
        }
        if (!cfg) return deny('UNPAIRED')
        if (input.action === 'pair') {
          if (device) return deny('CONFLICT')
          const failures = await tx
            .selectFrom('identity_audit')
            .select('seq')
            .where('action', '=', 'pair')
            .where('success', '=', 0)
            .where('at', '>', now - 30_000)
            .limit(5)
            .execute()
          if (failures.length >= 5)
            return { result: { ok: false, error: 'BLOCKED', retryAfterMs: 30000 } }
          const pair = await tx
            .selectFrom('identity_pairs')
            .selectAll()
            .where('code', '=', hash('pair', input.code))
            .where('expires', '>', now)
            .executeTakeFirst()
          if (!pair) return deny('FORBIDDEN')
          const issuer = await tx
            .selectFrom('employees')
            .selectAll()
            .where('id', '=', pair.issuer)
            .executeTakeFirst()
          if (!issuer?.active || !manager(issuer)) return deny('FORBIDDEN')
          audit.actor = issuer.id
          await tx.deleteFrom('identity_pairs').where('code', '=', pair.code).execute()
          return register(pair.name)
        }
        if (!device) return deny('UNPAIRED')
        if (input.action === 'login') {
          const employee = await tx
            .selectFrom('employees')
            .selectAll()
            .where('pin', '=', digest(input.pin))
            .where('active', '=', 1)
            .executeTakeFirst()
          const limit = await attempt(
            tx,
            device,
            'login',
            now,
            !!employee && input.pin.length === cfg.length,
          )
          if (limit.status !== 'ok' || !employee)
            return deny(limit.retryAfterMs ? 'BLOCKED' : 'PIN_INVALID', limit.retryAfterMs)
          audit.actor = employee.id
          const bearer = opaque()
          const expires = now + idleSeconds(device) * 1000
          await tx
            .deleteFrom('identity_sessions')
            .where((eb) =>
              eb.or([
                eb('employee_id', '=', employee.id),
                eb('device_id', '=', device.id),
                eb('expires', '<=', now),
              ]),
            )
            .execute()
          await tx
            .insertInto('identity_sessions')
            .values({
              token: hash('session', bearer),
              employee_id: employee.id,
              device_id: device.id,
              expires,
            })
            .execute()
          const renewed = await renew(tx, device, now, true)
          return finish(
            { ...(await sessionView(tx, employee, device, expires)), token: bearer },
            renewed ? cookie : undefined,
          )
        }
        const session = await tx
          .selectFrom('identity_sessions')
          .selectAll()
          .where('device_id', '=', device.id)
          .where('token', '=', hash('session', token))
          .where('expires', '>', now)
          .executeTakeFirst()
        if (!session) return deny('UNAUTHENTICATED')
        const actor = await tx
          .selectFrom('employees')
          .selectAll()
          .where('id', '=', session.employee_id)
          .where('active', '=', 1)
          .executeTakeFirst()
        if (!actor) return deny('UNAUTHENTICATED')
        audit.actor = actor.id
        if (input.action === 'logoutAll') {
          await tx.deleteFrom('identity_sessions').where('employee_id', '=', actor.id).execute()
          await tx.deleteFrom('identity_pairs').where('issuer', '=', actor.id).execute()
          audit.target = actor.id
          return finish()
        }
        if (input.action === 'logout') {
          await tx.deleteFrom('identity_sessions').where('token', '=', session.token).execute()
          return finish()
        }
        if (input.action === 'status' || input.action === 'touch') {
          const expires = input.action === 'touch' ? now + idleSeconds(device) * 1000 : session.expires
          if (input.action === 'touch') {
            await tx
              .updateTable('identity_sessions')
              .set({ expires })
              .where('token', '=', session.token)
              .execute()
            const limits = JSON.parse(device.limits)
            if ('sessionSeconds' in limits) {
              delete limits.sessionSeconds
              device.limits = JSON.stringify(limits)
            }
          }
          const renewed = await renew(tx, device, now, input.action === 'touch')
          const result = await sessionView(tx, actor, device, expires)
          if (input.action === 'status' && !actor.temporary && manager(actor))
            Object.assign(result, await directory(tx, actor, now))
          return finish(result, renewed ? cookie : undefined)
        }
        if (input.action !== 'changePin' && (actor.temporary || !manager(actor)))
          return deny('FORBIDDEN')
        // Only non-secret employee updates are replayable. Bind the receipt to the
        // authenticated operator and device. Never cache PINs or issued credentials.
        if (
          [
            'create',
            'update',
            'reset',
            'disable',
            'forceLogout',
            'unblock',
            'setIdle',
            'setDevice',
            'revokeDevice',
            'cancelPair',
          ].includes(input.action)
        ) {
          fingerprint = hash(
            'employee-command',
            // Keep M5.1's sorted entry array. Nested device policies need stable keys too.
            JSON.stringify(
              [
                actor.id,
                actor.role,
                device.id,
                Object.entries(input).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
              ],
              (_, value: unknown) =>
                value && typeof value === 'object' && !Array.isArray(value)
                  ? Object.fromEntries(
                      Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
                    )
                  : value,
            ),
          )
          const previous = await tx
            .selectFrom('identity_receipts')
            .selectAll()
            .where('id', '=', job.commandId)
            .executeTakeFirst()
          if (previous)
            return previous.fingerprint === fingerprint
              ? { result: JSON.parse(previous.result) as Success }
              : deny('CONFLICT')
        }
        if (input.action === 'cancelPair') {
          await tx.deleteFrom('identity_pairs').where('issuer', '=', actor.id).execute()
          return finish()
        }
        if (input.action === 'issuePair') {
          await tx
            .deleteFrom('identity_pairs')
            .where((eb) => eb.or([eb('issuer', '=', actor.id), eb('expires', '<=', now)]))
            .execute()
          const pairCode = String(randomInt(1_000_000)).padStart(6, '0')
          const pairing = { issuer: actor.id, expires: now + 300_000, code: hash('pair', pairCode) }
          await tx
            .insertInto('identity_pairs')
            .values({
              name: input.name.trim(),
              ...pairing,
            })
            .execute()
          // Different managers may each leave a live code on the same device.
          const config = settings(device)
          config.issued = [
            ...(config.issued ?? []).filter((row) => row.expires > now && row.issuer !== actor.id),
            pairing,
          ]
          await tx
            .updateTable('identity_devices')
            .set({ limits: JSON.stringify(config) })
            .where('id', '=', device.id)
            .execute()
          return finish({ pairCode, pendingPair: true })
        }
        const provided = 'adminPin' in input ? input.adminPin : 'pin' in input ? input.pin : ''
        const limit = await attempt(tx, device, 'approval', now, digest(provided) === actor.pin)
        if (limit.status !== 'ok')
          return deny(limit.retryAfterMs ? 'BLOCKED' : 'PIN_INVALID', limit.retryAfterMs)
        if (
          input.action === 'unblock' ||
          input.action === 'setIdle' ||
          input.action === 'revokeDevice' ||
          input.action === 'setDevice'
        ) {
          audit.target = input.deviceId
          const target = await tx
            .selectFrom('identity_devices')
            .selectAll()
            .where('id', '=', input.deviceId)
            .executeTakeFirst()
          if (
            !target ||
            !paired(target, now) ||
            ((input.action === 'unblock' || input.action === 'revokeDevice') && target.id === device.id)
          )
            return deny('INVALID')
          audit.detail = input.reason.replace(/[0-9]{4,}/g, '***')
          const limits = settings(target)
          if (input.action === 'revokeDevice') {
            await tx.deleteFrom('identity_sessions').where('device_id', '=', target.id).execute()
            for (const pair of limits.issued ?? [])
              await tx
                .deleteFrom('identity_pairs')
                .where('code', '=', pair.code)
                .where('issuer', '=', pair.issuer)
                .where('expires', '=', pair.expires)
                .execute()
            delete limits.issued
            limits.revoked = true
            await tx
              .updateTable('identity_devices')
              .set({ secret: hash('device', opaque()), limits: JSON.stringify(limits) })
              .where('id', '=', target.id)
              .execute()
            return finish()
          }
          if (input.action === 'unblock') Object.assign(limits, emptyPinLimits())
          else {
            const before = idleSeconds(target)
            const effective: number = limits.sessionSeconds ?? before
            limits.idleSeconds = input.seconds
            // An increased timeout must wait for the next authenticated touch or login.
            if (effective < input.seconds) limits.sessionSeconds = effective
            else delete limits.sessionSeconds
            audit.detail = JSON.stringify({ before, after: input.seconds, reason: audit.detail })
            if (input.action === 'setDevice') {
              limits.policy = input.policy
              audit.detail = JSON.stringify(
                {
                  before: { name: target.name, seconds: before, policy: policy(target) },
                  after: { name: input.name.trim(), seconds: input.seconds, policy: input.policy },
                  reason: input.reason,
                },
                (_, value: unknown) =>
                  typeof value === 'string' ? value.replace(/[0-9]{4,}/g, '***') : value,
              )
            }
            if (input.seconds < effective) {
              // Preserve last activity. A shorter policy can expire a session immediately.
              await tx
                .updateTable('identity_sessions')
                .set((eb) => ({ expires: eb('expires', '-', (effective - input.seconds) * 1000) }))
                .where('device_id', '=', target.id)
                .execute()
            }
          }
          await tx
            .updateTable('identity_devices')
            .set({
              name: input.action === 'setDevice' ? input.name.trim() : target.name,
              limits: JSON.stringify(limits),
            })
            .where('id', '=', target.id)
            .execute()
          return finish()
        }
        if ('employeeId' in input) audit.target = input.employeeId
        const change = await manageEmployee(tx, input, actor, cfg.length, now, digest)
        audit.target = change.target
        audit.detail = change.detail
        return finish({
          ...(change.temporaryPins ? { temporaryPins: change.temporaryPins } : {}),
          ...(input.action === 'resize' ? { length: input.length } : {}),
        })
      })
    } catch (error) {
      const code = error instanceof IdentityDenied ? error.code : 'UNAVAILABLE'
      await db
        .insertInto('identity_audit')
        .values({ ...audit, success: 0, detail: code })
        .execute()
      return { result: { ok: false, error: code } }
    }
  }
}

async function sessionView(tx: Tx, actor: Employee, device: Device, expiresAt: number) {
  const last = await tx
    .selectFrom('identity_audit')
    .select('seq')
    .where('success', '=', 1)
    .where((eb) =>
      eb.or([
        eb('action', '=', 'resize'),
        eb.and([
          eb('target', '=', actor.id),
          eb('action', 'in', [
            'disable',
            'reset',
            'changePin',
            'recover',
            'update',
            'forceLogout',
            'logoutAll',
          ]),
        ]),
      ]),
    )
    .orderBy('seq', 'desc')
    .executeTakeFirst()
  return {
    session: {
      employeeId: actor.id,
      displayName: actor.name,
      role: actor.role,
      ...stationScope(actor),
      deviceId: device.id,
      idleSeconds: idleSeconds(device),
      policy: policy(device),
      draftId: actor.id + ':' + (last?.seq ?? 0),
      expiresAt,
    },
    temporary: !!actor.temporary,
  }
}

export async function attempt(
  tx: Tx,
  device: Device,
  purpose: keyof PinLimits,
  now: number,
  valid: boolean,
) {
  const limits: PinLimits = JSON.parse(device.limits)
  const result = verifyWithLimit(limits, purpose, now, () => valid)
  if (purpose === 'login' && result.status === 'ok' && 'sessionSeconds' in result.limits)
    delete result.limits.sessionSeconds
  if (result.status === 'invalid' && !result.retryAfterMs && (await distributedFailures(tx, now))) {
    result.retryAfterMs = 30_000
    result.limits = {
      ...result.limits,
      [purpose]: { ...result.limits[purpose], blockedUntilMs: now + result.retryAfterMs },
    }
  }
  if (result.status !== 'blocked') {
    device.limits = JSON.stringify(result.limits)
    await tx
      .updateTable('identity_devices')
      .set({ limits: device.limits })
      .where('id', '=', device.id)
      .execute()
  }
  return result
}

async function distributedFailures(tx: Tx, now: number) {
  const rows = await tx
    .selectFrom('identity_audit')
    .select(['device', (eb) => eb.fn.countAll<number>().as('total')])
    .where('success', '=', 0)
    .where('at', '>', now - 60_000)
    .where('device', '!=', '')
    .where('detail', 'in', ['PIN_INVALID', 'BLOCKED'])
    .groupBy('device')
    .execute()
  return rows.length > 1 && rows.reduce((n, row) => n + row.total, 0) >= 10
}

async function directory(tx: Tx, actor: Employee, now: number): Promise<Partial<Success>> {
  const employees = await tx
    .selectFrom('employees as e')
    .leftJoin('identity_sessions as s', (join) =>
      join.onRef('s.employee_id', '=', 'e.id').on('s.expires', '>', now),
    )
    .select(['e.id', 'e.name', 'e.role', 'e.stations', 'e.active', 'e.temporary', 's.device_id'])
    .orderBy('e.name')
    .execute()
  const devices = await tx.selectFrom('identity_devices').selectAll().execute()
  const validDevices = new Set(devices.filter((d) => paired(d, now)).map((d) => d.id))
  const pending = await tx
    .selectFrom('identity_pairs')
    .select('issuer')
    .where('issuer', '=', actor.id)
    .where('expires', '>', now)
    .executeTakeFirst()
  const audit = await tx
    .selectFrom('identity_audit')
    .select(['at', 'action', 'actor', 'target', 'device', 'detail', 'success'])
    .orderBy('seq', 'desc')
    .limit(50)
    .execute()
  return {
    pendingPair: !!pending,
    securityAlert: await distributedFailures(tx, now),
    employees: employees.map((e) => ({
      id: e.id,
      name: e.name,
      role: e.role,
      ...stationScope(e),
      active: !!e.active,
      temporary: !!e.temporary,
      ...(e.device_id &&
      validDevices.has(e.device_id) &&
      (actor.role === 'owner' || e.id === actor.id || !manager(e))
        ? { deviceId: e.device_id }
        : {}),
    })),
    devices: devices.map((device) => {
      const { id, name } = device
      const l = settings(device)
      return {
        id,
        name,
        policy: policy(device),
        station: l.station ?? (name === 'Main POS' ? 'main' : 'secondary'),
        status: l.revoked ? 'revoked' : validDevices.has(id) ? 'paired' : 'expired',
        pairingExpiresAt: deadline(l),
        lastActive: l.lastActive ?? null,
        lastSeen: l.lastSeen ?? 0,
        idleSeconds: idleSeconds(device),
        blockedUntil: Math.max(l.login.blockedUntilMs, l.approval.blockedUntilMs),
      }
    }),
    audit: audit.map((row) => ({ ...row, success: !!row.success })),
  }
}
