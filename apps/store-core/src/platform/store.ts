import { sql } from 'kysely'
import { validEmployeeCommand, validEmployeeContact, type ApprovalMode } from '@dinehalo/contracts'
import { claimsIdentity, filterState, canInitiate } from '../modules/access/index.ts'
import { settingsArchive, activeSettings } from '../modules/settings/index.ts'
import { searchAudit } from '../modules/audit/index.ts'
import type { createApprovals } from '../modules/approval/index.ts'
import { requireRule, Rejected } from './errors.ts'
import { snapshot } from '../queries.ts'
import { principalFor, type SessionLookup } from './principal.ts'
import type { DB, Tx } from './schema.ts'
import { commandFingerprint, execute } from './commands.ts'
import { accessContact } from './contacts.ts'
import { validKitchenRequest } from '@dinehalo/contracts'
import {
  listLegacy,
  reviewLegacy,
  readConfig,
  previewConfig,
  kitchenAction,
  workBoard,
  printBoard,
  packBoard,
  carryPreview,
} from '../modules/kitchen/index.ts'

import { activeDrawer, m8, blindCount } from '../modules/m8/index.ts'
import type { createSync } from '../modules/m9/index.ts'
import { m10 } from '../modules/m10/index.ts'
import { m12 } from '../modules/m12/index.ts'
export type StoreJob = {
  kind: 'store'
  route:
    | 'events'
    | 'state'
    | 'archive'
    | 'command'
    | 'contact'
    | 'approval'
    | 'audit'
    | 'receipt'
    | 'kitchen'
    | 'm8'
    | 'm9'
    | 'm10'
    | 'm12'
  approval?: string
  device: string
  token: string
  requestId: string
  input?: unknown
}
export type StoreReply = { restart?: boolean; status: number; body: unknown }

export async function runStore(
  db: DB,
  lookup: SessionLookup,
  job: StoreJob,
  mode: ApprovalMode,
  approvals: Awaited<ReturnType<typeof createApprovals>>,
  sync: ReturnType<typeof createSync>,
): Promise<StoreReply | (() => Promise<StoreReply>)> {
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
  const rejected = async (
    status = 403,
    code = 'FORBIDDEN',
    action: string = route,
    target = requestId,
  ) => {
    await db
      .insertInto('identity_audit')
      .values({
        actor: actor.id,
        device: current.device.id,
        at: Date.now(),
        action,
        target,
        detail: code,
        success: 0,
      })
      .execute()
    return deny(status, code)
  }
  if (
    ['m8', 'm9', 'm10', 'command', 'kitchen'].includes(route) &&
    (await sql`select 1 from m12_config where key='maintenance' and value!=''`.execute(db)).rows.length
  )
    return deny(409, 'MAINTENANCE')
  if (route !== 'm8' && (await blindCount(db, actor.id))) return deny(423, 'COUNTING')
  if (route === 'kitchen') {
    if (!validKitchenRequest(input)) return rejected(400, 'INVALID')
    if (input.action === 'scope') {
      const authorized =
        management ||
        actor.role === 'expo' ||
        (actor.role === 'kitchen' && (JSON.parse(actor.stations) as string[]).includes(input.station))
      return authorized
        ? { status: 200, body: { ok: true, station: input.station, role: actor.role } }
        : rejected()
    }
    if (
      input.action === 'board' ||
      input.action === 'packing' ||
      ('commandId' in input && input.action !== 'review')
    ) {
      try {
        const body = await db.transaction().execute(async (tx) => {
          const live = await lookup(tx, device, token, Date.now())
          requireRule(live && live.actor.id === actor.id, 'FORBIDDEN')
          const person = {
            id: actor.id,
            device: live.device.id,
            role: live.actor.role,
            stations: JSON.parse(live.actor.stations) as string[],
          }
          if (input.action === 'board') return workBoard(tx, input, person, Date.now())
          if (input.action === 'packing') return packBoard(tx, person)
          return kitchenAction(tx, input, person)
        })
        return { status: 200, body }
      } catch (error) {
        const code = error instanceof Rejected ? error.code : 'INTERNAL'
        return rejected(
          code === 'FORBIDDEN' ? 403 : code === 'INTERNAL' ? 500 : 409,
          code,
          'kitchen:' + input.action,
          'commandId' in input ? input.commandId : requestId,
        )
      }
    }
    if (!management) return rejected()
    if (input.action === 'jobs') return { status: 200, body: await db.transaction().execute(printBoard) }
    if (input.action === 'config')
      return { status: 200, body: { ok: true, ...(await db.transaction().execute(readConfig)) } }
    if (input.action === 'preview')
      return {
        status: 200,
        body: {
          ok: true,
          rows: await db.transaction().execute((tx) => previewConfig(tx, input.config)),
        },
      }
    if (input.action === 'legacy')
      return { status: 200, body: { ok: true, tasks: await db.transaction().execute(listLegacy) } }
    try {
      const body = await db.transaction().execute(async (tx) => {
        const live = await lookup(tx, device, token, Date.now())
        if (!live || live.actor.id !== actor.id || !['owner', 'manager'].includes(live.actor.role))
          return undefined
        return reviewLegacy(tx, input, actor.id, live.device.id)
      })
      if (body === undefined) return rejected(401, 'UNAUTHENTICATED', 'kitchen:review', input.taskId)
      if (!body) return rejected(409, 'CONFLICT', 'kitchen:review', input.taskId)
      return { status: 200, body }
    } catch {
      return rejected(500, 'INTERNAL', 'kitchen:review', input.taskId)
    }
  }
  if (actor.role === 'kitchen' || actor.role === 'expo') return rejected()
  const ctx = { actor: actor.id, terminal: 'POS-' + current.device.id, role: actor.role, requestId }
  if (route === 'm8') {
    const grant =
      job.approval && input && typeof input === 'object'
        ? approvals.resolve(current, token, job.approval, 'm8', input)
        : undefined
    const result = await m8(db, input, {
      ...ctx,
      approve: async (tx) => {
        requireRule(grant && grant.scopes.includes('manager'), 'APPROVAL_REQUIRED')
        await approvals.consume(tx, grant)
        return grant.approver
      },
    })
    if (grant) approvals.finish(grant.id)
    return result
  }
  if (route === 'm9') {
    const action = (input as { action?: string })?.action
    if (
      !management &&
      !(actor.role === 'cashier' && action && ['alerts', 'orders', 'sync'].includes(action))
    )
      return rejected()
    return () =>
      sync.request(input, {
        ...ctx,
        verify: async (tx) => {
          const live = await lookup(tx, device, token, Date.now())
          requireRule(
            live && live.actor.id === actor.id && ['manager', 'owner'].includes(live.actor.role),
            'FORBIDDEN',
          )
          if (
            (await sql`select 1 from m12_config where key='maintenance' and value!=''`.execute(tx)).rows
              .length
          )
            throw Error('MAINTENANCE')
        },
      })
  }
  if (route === 'm10') return actor.role === 'server' ? rejected() : m10(db, input, ctx)
  if (route === 'm12') return management ? m12(db, input, ctx) : rejected()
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
      const cash =
        role === 'cashier' &&
        ['cash', 'payBills', 'takePayment', 'adjustPayment', 'paymentReview', 'confirmCash'].includes(
          event.kind,
        )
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
    const state = await db.transaction().execute(async (tx) => {
      const data = await snapshot(tx, mode, true)
      data.drawer = await activeDrawer(tx, actor.id, 'POS-' + current.device.id)
      if (
        actor.role !== 'server' &&
        (await sql`select 1 from m12_config where key='layout' and value='dispatch'`.execute(tx)).rows
          .length
      )
        data.dispatchFirst = true
      const day = data.days.find((d) => !d.closed)
      if (day && management && data.closing) {
        const kitchen = await carryPreview(tx, day.id)
        if (kitchen) data.closing.kitchen = kitchen
      }
      const board = await workBoard(
        tx,
        { action: 'board' },
        { id: actor.id, role: actor.role, device: current.device.id, stations: [] },
        Date.now(),
      )
      const jobs = await tx
        .selectFrom('kitchen_jobs')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('status', 'in', ['unsent', 'expired', 'unknown'])
        .executeTakeFirstOrThrow()
      const warning = board.items.filter((i) => i.alert === 'warning').length
      const overdue = board.items.filter((i) => i.alert === 'overdue').length
      const notices = board.items.filter((i) => i.notice).length
      if (warning || overdue || jobs.n || notices)
        data.kitchenAlerts = { warning, overdue, printing: jobs.n, notices }
      return data
    })
    return { status: 200, body: filterState(state, actor.role) }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return deny(400, 'INVALID')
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
