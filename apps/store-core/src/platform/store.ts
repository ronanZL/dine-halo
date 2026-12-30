import { validEmployeeCommand, validEmployeeContact, type ApprovalMode } from '@dinehalo/contracts'
import { claimsIdentity, filterState, canInitiate } from '../modules/access/index.ts'
import { settingsArchive, activeSettings } from '../modules/settings/index.ts'
import { searchAudit } from '../modules/audit/index.ts'
import type { createApprovals } from '../modules/approval/index.ts'
import { requireRule } from './errors.ts'
import { snapshot } from '../queries.ts'
import { principalFor, type SessionLookup } from './principal.ts'
import type { DB, Tx } from './schema.ts'
import { commandFingerprint, execute } from './commands.ts'
import { accessContact } from './contacts.ts'

export type StoreJob = {
  kind: 'store'
  route: 'events' | 'state' | 'archive' | 'command' | 'contact' | 'approval' | 'audit' | 'receipt'
  approval?: string
  device: string
  token: string
  requestId: string
  input?: unknown
}
export type StoreReply = { status: number; body: unknown }

export async function runStore(
  db: DB,
  lookup: SessionLookup,
  job: StoreJob,
  mode: ApprovalMode,
  approvals: Awaited<ReturnType<typeof createApprovals>>,
): Promise<StoreReply> {
  const { device, token, input, requestId, route } = job
  const deny = (status: number, code = 'FORBIDDEN') => ({
    status,
    body: { ok: false, error: { code, requestId } },
  })
  const current = await db.transaction().execute((tx) => lookup(tx, device, token, Date.now()))
  if (!current) return deny(401, 'UNAUTHENTICATED')
  const { actor } = current
  const management = actor.role === 'manager' || actor.role === 'owner'
  // Internal subscription binding only. Never forward employee IDs over the socket.
  if (route === 'events') return { status: 200, body: actor.id }
  if (route === 'receipt') {
    if (
      !input ||
      typeof input !== 'object' ||
      Object.keys(input).some((k) => k !== 'commandId' && k !== 'input') ||
      !('commandId' in input) ||
      typeof input.commandId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(input.commandId)
    )
      return deny(400, 'INVALID')
    const commandId = input.commandId
    const original = 'input' in input ? input.input : undefined
    if (
      original !== undefined &&
      (!original ||
        typeof original !== 'object' ||
        claimsIdentity(original) ||
        !('commandId' in original) ||
        original.commandId !== commandId)
    )
      return deny(400, 'INVALID')
    return db.transaction().execute(async (tx) => {
      const live = await lookup(tx, device, token, Date.now())
      if (!live) return deny(401, 'UNAUTHENTICATED')
      const entry = await tx
        .selectFrom('commands')
        .select(['result', 'fingerprint'])
        .where('id', '=', commandId)
        .executeTakeFirst()
      if (!entry?.result) return { status: 200, body: { ok: true, status: 'absent' } }
      const event = await tx
        .selectFrom('audit')
        .select(['kind', 'actor', 'terminal'])
        .where('command_id', '=', commandId)
        .where('outcome', '=', 'success')
        .where('kind', '!=', 'contact')
        .executeTakeFirst()
      if (!event || event.kind === 'contact') return deny(503, 'UNAVAILABLE')
      const role = live.actor.role
      const own = live.actor.id === event.actor && canInitiate({ role, active: true }, event.kind)
      const cash = role === 'cashier' && ['cash', 'payBills', 'confirmCash'].includes(event.kind)
      if (!own && !cash && role !== 'manager' && role !== 'owner') return deny(403)
      if (original) {
        if (!own) return deny(403)
        const command = { ...original, actor: event.actor, terminal: event.terminal }
        if (!validEmployeeCommand(command) || commandFingerprint(command, true) !== entry.fingerprint)
          return deny(409, 'COMMAND_MISMATCH')
      }
      return {
        status: 200,
        body: {
          ok: true,
          status: 'committed',
          result: JSON.parse(entry.result),
          actor: event.actor,
          terminal: event.terminal,
        },
      }
    })
  }
  if (route === 'approval') return approvals.handle(current, token, input)
  if (route === 'audit') {
    if (!management) return deny(403)
    const result = await searchAudit(db, input)
    return { status: result.ok ? 200 : 400, body: result }
  }
  if (route === 'archive')
    return management
      ? { status: 200, body: await db.transaction().execute(settingsArchive) }
      : deny(403)
  mode = (await db.transaction().execute(activeSettings))?.data.approvalMode ?? mode
  if (route === 'state') {
    const state = await db.transaction().execute((tx) => snapshot(tx, mode, true))
    return { status: 200, body: filterState(state, actor.role) }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return deny(400, 'INVALID')
  const rejected = async () => {
    await db
      .insertInto('identity_audit')
      .values({
        actor: actor.id,
        device: current.device.id,
        at: Date.now(),
        action: route,
        target: requestId,
        detail: 'FORBIDDEN',
        success: 0,
      })
      .execute()
    return deny(403)
  }
  if (claimsIdentity(input)) return rejected()
  const id = job.approval ?? ''
  const grant = id ? approvals.resolve(current, token, id, route, input) : undefined
  const bound = {
    ...input,
    actor: actor.id,
    terminal: 'POS-' + current.device.id,
    ...(grant?.scopes.includes('manager') ? { approvedBy: grant.approver } : {}),
    ...(grant?.scopes.includes('receiver') ? { confirmedBy: grant.approver } : {}),
    ...(grant?.scopes.includes('assistance') ? { assistedBy: grant.approver } : {}),
    ...(grant?.scopes.includes('restock') &&
    'restock' in input &&
    input.restock &&
    typeof input.restock === 'object'
      ? { restock: { ...input.restock, approvedBy: grant.approver } }
      : {}),
  }
  async function consume(tx: Tx) {
    requireRule(!id || grant, 'APPROVAL_REQUIRED')
    if (grant) await approvals.consume(tx, grant)
  }
  if (route === 'contact') {
    if (actor.role === 'server') return rejected()
    if (!validEmployeeContact(bound)) return deny(400, 'INVALID')
    const body = await accessContact(db, bound, requestId, consume)
    if (grant) approvals.finish(grant.id)
    return { status: body.error ? 409 : 200, body }
  }
  if (!validEmployeeCommand(bound)) return deny(400, 'INVALID')
  if (!canInitiate({ active: true, role: actor.role }, bound.kind)) return rejected()
  const body = await execute(db, bound, requestId, mode, principalFor(lookup, device, token), consume)
  if (grant) approvals.finish(grant.id)
  return {
    status: body.ok
      ? 200
      : body.error.code === 'INTERNAL'
        ? 500
        : body.error.code === 'FORBIDDEN'
          ? 403
          : 409,
    body,
  }
}
