import { it, expect } from 'vitest'
import { canInitiate, acceptsApproval, authorizeEntry } from '../src/modules/access/index.ts'
import { CommandSchema } from '@dinehalo/contracts'

const device = { id: 'd1', paired: true, currentSessionId: 's1' }
const employee = { id: 'e1', role: 'cashier', active: true, currentSessionId: 's1' } as const
const session = { id: 's1', employeeId: 'e1', deviceId: 'd1', expiresAt: 1000 }
const snapshot = { device, employee, session }

it('D01: every protected entry requires both a paired terminal and its current employee session', () => {
  for (const request of [
    { route: 'state' },
    { route: 'events' },
    { route: 'archive' },
    { route: 'contact', payload: { action: 'view' } },
    { route: 'command', payload: { kind: 'cash' } },
  ] as const) {
    expect(authorizeEntry({ ...snapshot, device: null }, request, 999)).toBe('unpaired')
    expect(authorizeEntry({ ...snapshot, device: { ...device, paired: false } }, request, 999)).toBe(
      'unpaired',
    )
    expect(authorizeEntry({ ...snapshot, session: null }, request, 999)).toBe('unauthenticated')
    expect(authorizeEntry(snapshot, request, 1000)).toBe('unauthenticated')
    expect(
      authorizeEntry({ ...snapshot, employee: { ...employee, role: 'manager' } }, request, 999),
    ).toBe('ok')
  }
})

it('A03: changing role, losing pairing or superseding a session takes effect on the next request', () => {
  const cash = { route: 'command', payload: { kind: 'cash' } } as const
  expect(authorizeEntry(snapshot, cash, 999)).toBe('ok')
  const contact = { route: 'contact', payload: { action: 'search' } } as const
  expect(authorizeEntry(snapshot, contact, 999)).toBe('ok')
  expect(authorizeEntry({ ...snapshot, employee: { ...employee, role: 'server' } }, contact, 999)).toBe(
    'forbidden',
  )
  expect(authorizeEntry(snapshot, { route: 'archive' }, 999)).toBe('forbidden')
  expect(authorizeEntry({ ...snapshot, employee: { ...employee, role: 'server' } }, cash, 999)).toBe(
    'forbidden',
  )
  for (const change of [
    { employee: null },
    { employee: { ...employee, active: false } },
    { employee: { ...employee, currentSessionId: 's2' } },
    { device: { ...device, currentSessionId: null } },
    { device: { ...device, id: 'd2' } },
    { session: { ...session, employeeId: 'e2' } },
  ]) {
    expect(authorizeEntry({ ...snapshot, ...change }, cash, 999)).toBe('unauthenticated')
  }
})

it('A05: rejects caller identity fields even when matching the real device or employee', () => {
  for (const claim of [
    { actor: employee.id },
    { terminal: device.id },
    { approvedBy: 'Demo Chen' },
    { restock: { approvedBy: 'Demo Chen' } },
    { assistedBy: null },
    { confirmedBy: '' },
    { role: 'owner' },
  ]) {
    const request = { route: 'command', payload: { kind: 'send', ...claim } } as const
    expect(authorizeEntry(snapshot, request, 999)).toBe('clientIdentity')
  }
  const payload = { action: 'copy', approvedBy: 'Demo Chen' } as const
  expect(authorizeEntry(snapshot, { route: 'contact', payload }, 999)).toBe('clientIdentity')
})

it('A01–A03: every command has a minimum role, checked against the current employee', () => {
  const current = { role: 'cashier', active: true } as const
  expect(canInitiate(current, 'payBills')).toBe(true)
  expect(canInitiate({ ...current, role: 'server' }, 'payBills')).toBe(false)
  expect(canInitiate({ ...current, active: false }, 'cash')).toBe(false)
  expect(canInitiate(current, 'closeDay')).toBe(false)
  expect(canInitiate(current, 'openDay')).toBe(true)
  expect(canInitiate({ ...current, role: 'server' }, 'send')).toBe(true)
  for (const schema of CommandSchema.anyOf) {
    const kind = schema.properties.kind.const
    expect(canInitiate({ role: 'manager', active: true }, kind), kind).toBe(true)
    expect(canInitiate({ role: 'owner', active: true }, kind), kind).toBe(true)
  }
})

it('A05/A10: a verified grant is local, command-bound, short-lived and revocable', () => {
  const target = { sessionId: 's1', deviceId: 'd1', commandId: 'c1', fingerprint: 'f1' }
  const grant = { ...target, approverId: 'm1', requestedAt: 0, verifiedAt: 119999 }
  const manager = { id: 'm1', active: true, role: 'manager' } as const
  const now = grant.verifiedAt + 14999
  expect(acceptsApproval(target, grant, manager, now)).toBe(true)
  expect(acceptsApproval(target, grant, manager, now + 1)).toBe(false)
  expect(acceptsApproval(target, { ...grant, verifiedAt: 120000 }, manager, now)).toBe(false)
  expect(acceptsApproval(target, grant, { ...manager, active: false }, now)).toBe(false)
  expect(acceptsApproval(target, grant, { ...manager, role: 'cashier' }, now)).toBe(false)
  expect(acceptsApproval(target, grant, { ...manager, id: 'm2' }, now)).toBe(false)
  for (const key of Object.keys(target)) {
    expect(acceptsApproval({ ...target, [key]: 'changed' }, grant, manager, now), key).toBe(false)
  }
})
