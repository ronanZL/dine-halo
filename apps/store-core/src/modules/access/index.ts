import { mayInitiateCommand } from '@dinehalo/contracts'
import type { Command, ContactRequest, EmployeeRole } from '@dinehalo/contracts'
export { filterState } from './projection.ts'

const rank = { kitchen: -1, expo: -1, server: 0, cashier: 1, manager: 2, owner: 3 } as const

type Employee = { active: boolean; role: EmployeeRole }

export function canInitiate(employee: Employee, kind: Command['kind']) {
  return employee.active && mayInitiateCommand(employee.role, kind)
}

type SessionHolder = { id: string; currentSessionId: string | null }
export type AccessSnapshot = {
  device: (SessionHolder & { paired: boolean }) | null
  employee: (SessionHolder & Employee) | null
  session: { id: string; deviceId: string; employeeId: string; expiresAt: number } | null
}

type Entry =
  | { route: 'state' | 'events' | 'archive' }
  | { route: 'command'; payload: { kind: Command['kind'] } }
  | { route: 'contact'; payload: { action: ContactRequest['action'] } }

const claims = ['actor', 'terminal', 'role', 'approvedBy', 'assistedBy', 'confirmedBy']
export function claimsIdentity(payload: object) {
  if (claims.some((name) => Object.hasOwn(payload, name))) return true
  const restock = 'restock' in payload && payload.restock
  return !!restock && typeof restock === 'object' && claims.some((name) => Object.hasOwn(restock, name))
}

// Pass the unmodified request and fresh transaction rows selected by trusted credentials.
// Entry permission does not replace schema validation, object access or a verified grant.
export function authorizeEntry(
  { device, employee, session }: AccessSnapshot,
  entry: Entry,
  now: number,
) {
  if (!device?.paired) return 'unpaired'
  if (
    !session ||
    !employee?.active ||
    !(session.expiresAt > now) ||
    device.id !== session.deviceId ||
    employee.id !== session.employeeId ||
    device.currentSessionId !== session.id ||
    employee.currentSessionId !== session.id
  )
    return 'unauthenticated'
  if ('payload' in entry && claimsIdentity(entry.payload)) return 'clientIdentity'
  switch (entry.route) {
    case 'state':
      return rank[employee.role] >= rank.server ? 'ok' : 'forbidden'
    case 'events':
      return 'ok'
    case 'archive':
      return rank[employee.role] >= rank.manager ? 'ok' : 'forbidden'
    case 'contact':
      return rank[employee.role] >= rank.cashier ? 'ok' : 'forbidden'
    case 'command':
      return canInitiate(employee, entry.payload.kind) ? 'ok' : 'forbidden'
    default:
      return 'forbidden'
  }
}

type ApprovalTarget = {
  sessionId: string
  deviceId: string
  commandId: string
  fingerprint: string
}

type VerifiedGrant = ApprovalTarget & {
  approverId: string
  requestedAt: number
  verifiedAt: number
}

// All arguments come from Store Core. The transaction must also consume the grant once.
export function acceptsApproval(
  target: ApprovalTarget,
  grant: VerifiedGrant,
  approver: Employee & { id: string },
  now: number,
) {
  const waited = grant.verifiedAt - grant.requestedAt
  const age = now - grant.verifiedAt
  return (
    approver.active &&
    rank[approver.role] >= rank.manager &&
    approver.id === grant.approverId &&
    waited >= 0 &&
    waited < 120_000 &&
    age >= 0 &&
    age < 15_000 &&
    target.sessionId === grant.sessionId &&
    target.deviceId === grant.deviceId &&
    target.commandId === grant.commandId &&
    target.fingerprint === grant.fingerprint
  )
}
