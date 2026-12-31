import { randomUUID } from 'node:crypto'
import type { Selectable } from 'kysely'
import { validEmployeeCommand, validEmployeeContact } from '@dinehalo/contracts'
import type { OrderId } from '@dinehalo/domain-primitives'
import type { DB, Tx, Schema } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { canInitiate, claimsIdentity } from '../access/index.ts'
import { attempt, identityKey, paired } from '../sessions/index.ts'

type Employee = Selectable<Schema['employees']>
type Current = { actor: Employee; device: Schema['identity_devices'] }
type Route = 'command' | 'contact' | 'm8'
type Scope = 'manager' | 'assistance' | 'receiver' | 'restock'
type Request = {
  id: string
  actor: string
  device: string
  session: string
  route: Route
  fingerprint: string
  target: string
  orderId: string | null
  receiver: string | null
  scopes: Scope[]
  expiresAt: number
}
export type Grant = Request & { approver: string; credential: string }
type Reply = { status: number; body: unknown }

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input)
}

function describe(current: Current, route: unknown, input: unknown, scopes: unknown) {
  if (
    !record(input) ||
    claimsIdentity(input) ||
    !Array.isArray(scopes) ||
    !scopes.length ||
    scopes.length > 4 ||
    new Set(scopes).size !== scopes.length
  )
    return
  if (route === 'm8') {
    if (
      !['cashier', 'manager', 'owner'].includes(current.actor.role) ||
      scopes.length !== 1 ||
      scopes[0] !== 'manager' ||
      typeof input.id !== 'string' ||
      !/^[-_a-zA-Z0-9]{1,100}$/.test(input.id) ||
      !['expense', 'packaging', 'transfer', 'reverse'].includes(String(input.action))
    )
      return
    return { target: input.id, orderId: null, receiver: null }
  }
  const bound = { ...input, actor: current.actor.id, terminal: 'POS-' + current.device.id }
  if (
    route === 'contact' &&
    validEmployeeContact(bound) &&
    canInitiate({ role: current.actor.role, active: !!current.actor.active }, 'cash') &&
    'orderId' in bound &&
    scopes.length === 1 &&
    scopes[0] === 'manager'
  ) {
    return { target: bound.orderId, orderId: bound.orderId, receiver: null }
  }
  if (
    route !== 'command' ||
    !validEmployeeCommand(bound) ||
    !canInitiate({ active: !!current.actor.active, role: current.actor.role }, bound.kind)
  )
    return
  for (const scope of scopes) {
    if (scope === 'manager') continue
    if (scope === 'receiver' && bound.kind === 'handoff') continue
    if (scope === 'restock' && bound.kind === 'cancelPortion' && bound.restock) continue
    if (scope === 'assistance' && 'orderId' in bound) continue
    return
  }
  return {
    target: bound.commandId,
    orderId: 'orderId' in bound ? bound.orderId : null,
    receiver: bound.kind === 'handoff' ? bound.server : null,
  }
}

async function authorized(tx: Tx, request: Request, employee: Employee) {
  if (
    !employee.active ||
    employee.temporary ||
    !employee.pin ||
    employee.role === 'kitchen' ||
    employee.role === 'expo'
  )
    return false
  for (const scope of request.scopes) {
    if (scope === 'receiver') {
      if (request.receiver !== employee.id) return false
      continue
    }
    if (employee.role === 'manager' || employee.role === 'owner') continue
    if (scope !== 'assistance' || !request.orderId) return false
    const row = await tx
      .selectFrom('orders as o')
      .innerJoin('dining_sessions as d', 'd.session_id', 'o.session_id')
      .select('d.server')
      .where('o.id', '=', request.orderId as OrderId)
      .executeTakeFirst()
    if (row?.server !== employee.id) return false
  }
  return true
}

async function activeSession(tx: Tx, session: string, device: string, actor: string, now: number) {
  return tx
    .selectFrom('identity_sessions as s')
    .innerJoin('identity_devices as d', 'd.id', 's.device_id')
    .innerJoin('employees as e', 'e.id', 's.employee_id')
    .selectAll('d')
    .where('s.token', '=', session)
    .where('s.device_id', '=', device)
    .where('s.employee_id', '=', actor)
    .where('s.expires', '>', now)
    .where('e.active', '=', 1)
    .where('e.temporary', '=', 0)
    .executeTakeFirst()
}

export async function createApprovals(db: DB, path: string) {
  const { hash } = await identityKey(db, path)
  const pending = new Map<string, (Request & { approver?: never }) | Grant>()
  function fingerprint(input: object) {
    return hash(
      'approval',
      JSON.stringify(input, (_, value: unknown) =>
        record(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((k) => [k, value[k]]),
            )
          : value,
      ),
    )
  }
  function find(current: Current, token: string, id: string) {
    const entry = pending.get(id)
    if (
      entry &&
      entry.expiresAt > Date.now() &&
      entry.session === hash('session', token) &&
      entry.actor === current.actor.id &&
      entry.device === current.device.id
    )
      return entry
  }
  async function handle(current: Current, token: string, input: unknown): Promise<Reply> {
    const now = Date.now()
    const actor = current.actor.id,
      device = current.device.id,
      session = hash('session', token)
    for (const [id, item] of pending) if (item.expiresAt <= now) pending.delete(id)
    return db.transaction().execute(async (tx) => {
      let orderId: string | null = null
      const deny = async (status: number, code: string, retryAfterMs = 0) => {
        // Only bind denials from this session to persisted orders. Never log a
        // client-supplied identifier, guessed PIN, or purported approver.
        const order = orderId
          ? await tx
              .selectFrom('orders')
              .select('id')
              .where('id', '=', orderId as OrderId)
              .executeTakeFirst()
          : undefined
        await tx
          .insertInto('identity_audit')
          .values({
            at: now,
            actor,
            device,
            action: 'approval',
            target: order?.id ?? '',
            detail: code,
            success: 0,
          })
          .execute()
        return {
          status,
          body: { ok: false, error: { code, ...(retryAfterMs ? { retryAfterMs } : {}) } },
        }
      }
      const active = await activeSession(tx, session, device, actor, now)
      if (!active || !paired(active, now)) return deny(401, 'UNAUTHENTICATED')
      if (!record(input)) return deny(400, 'INVALID')
      if (input.action === 'begin') {
        const { route, input: payload, scopes } = input
        if (
          Object.keys(input).length !== 4 ||
          !record(payload) ||
          (route !== 'command' && route !== 'contact' && route !== 'm8')
        )
          return deny(400, 'INVALID')
        const details = describe(current, route, payload, scopes)
        if (!details) return deny(403, 'FORBIDDEN')
        const id = randomUUID(),
          expiresAt = now + 120000
        for (const [key, item] of pending) if (item.device === device) pending.delete(key)
        pending.set(id, {
          ...details,
          id,
          actor,
          device,
          session,
          route,
          scopes: scopes as Scope[],
          fingerprint: fingerprint(payload),
          expiresAt,
        })
        return { status: 200, body: { ok: true, id, expiresAt } }
      }
      if (typeof input.id !== 'string') return deny(400, 'INVALID')
      const entry = find(current, token, input.id)
      if (!entry) return deny(409, 'APPROVAL_REQUIRED')
      orderId = entry.orderId
      if (input.action === 'cancel' && Object.keys(input).length === 2) {
        pending.delete(entry.id)
        return { status: 200, body: { ok: true } }
      }
      if (
        input.action !== 'verify' ||
        Object.keys(input).length !== 3 ||
        typeof input.pin !== 'string' ||
        !/^\d{4}(?:\d\d)?$/.test(input.pin)
      )
        return deny(400, 'INVALID')
      if (entry.approver) return deny(409, 'APPROVAL_REQUIRED')
      const employee = await tx
        .selectFrom('employees')
        .selectAll()
        .where('pin', '=', hash('pin', input.pin))
        .executeTakeFirst()
      const limit = await attempt(
        tx,
        active,
        'approval',
        now,
        !!employee && (await authorized(tx, entry, employee)),
      )
      if (limit.retryAfterMs) return deny(429, 'BLOCKED', limit.retryAfterMs)
      if (limit.status !== 'ok' || !employee?.pin) return deny(403, 'PIN_INVALID')
      const expiresAt = now + 15000
      pending.set(entry.id, {
        ...entry,
        approver: employee.id,
        credential: hash(entry.id, employee.pin),
        expiresAt,
      })
      return { status: 200, body: { ok: true, name: employee.name, expiresAt } }
    })
  }

  function resolve(
    current: Current,
    token: string,
    id: string,
    route: Route,
    input: object,
  ): Grant | undefined {
    const grant = find(current, token, id)
    if (!grant) return
    if (grant.route !== route || grant.fingerprint !== fingerprint(input)) {
      pending.delete(id)
      return
    }
    if (grant.approver) return grant
  }
  async function consume(tx: Tx, grant: Grant) {
    const now = Date.now()
    requireRule(pending.get(grant.id) === grant && grant.expiresAt > now, 'APPROVAL_REQUIRED')
    const device = await activeSession(tx, grant.session, grant.device, grant.actor, now)
    requireRule(device && paired(device, now), 'FORBIDDEN')
    const employee = await tx
      .selectFrom('employees')
      .selectAll()
      .where('id', '=', grant.approver)
      .executeTakeFirst()
    requireRule(
      employee?.pin &&
        hash(grant.id, employee.pin) === grant.credential &&
        (await authorized(tx, grant, employee)),
      'APPROVAL_REQUIRED',
    )
    // A committed scope marker prevents double consumption. Rollback leaves the grant usable.
    const prior = await tx
      .selectFrom('identity_audit')
      .select('seq')
      .where('target', '=', grant.id)
      .where('action', 'like', 'approval:%')
      .where('success', '=', 1)
      .executeTakeFirst()
    requireRule(!prior, 'APPROVAL_REQUIRED')
    await tx
      .insertInto('identity_audit')
      .values(
        grant.scopes.map((scope) => ({
          actor: grant.actor,
          device: grant.device,
          at: now,
          success: 1,
          action: 'approval:' + scope,
          target: grant.id,
          detail: JSON.stringify({ approver: grant.approver, target: grant.target, route: grant.route }),
        })),
      )
      .execute()
  }
  function finish(id: string) {
    pending.delete(id)
  }
  return { handle, resolve, consume, finish }
}
