import { demoManager, demoStaff } from '@dinehalo/contracts'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'

export async function serviceStaff(tx: Tx) {
  const employees = await tx
    .selectFrom('employees')
    .select(['id', 'name', 'active'])
    .where('role', 'not in', ['kitchen', 'expo'])
    .orderBy('name')
    .orderBy('id')
    .execute()
  return employees.map((row) => ({ ...row, active: !!row.active }))
}

function demo(actor: string | undefined) {
  return actor === undefined || demoStaff.some((name) => actor === name)
}

async function activeRole(tx: Tx, id: string | null) {
  if (!id) return
  return (
    await tx
      .selectFrom('employees')
      .select('role')
      .where('id', '=', id)
      .where('role', 'not in', ['kitchen', 'expo'])
      .where('active', '=', 1)
      .executeTakeFirst()
  )?.role
}

// Actor and approver must already have been bound by Store Core. Recheck current
// roles before the protected change, including when the operator self-approves.
export async function canApprove(
  tx: Tx,
  actor: string | undefined,
  approver: string | undefined,
  responsible?: string | null,
) {
  if (!approver) return false
  if (demo(actor)) return approver === demoManager || approver === responsible
  const employee = await tx
    .selectFrom('employees')
    .select('role')
    .where('id', '=', approver)
    .where('role', 'not in', ['kitchen', 'expo'])
    .where('active', '=', 1)
    .where('temporary', '=', 0)
    .executeTakeFirst()
  return (
    !!employee && (employee.role === 'manager' || employee.role === 'owner' || approver === responsible)
  )
}

export async function checkAssignment(
  tx: Tx,
  actor: string | undefined,
  previous: string | null,
  next: string | null,
) {
  if (demo(actor)) return
  requireRule(await activeRole(tx, next), 'FORBIDDEN')
  if (previous && !(await activeRole(tx, previous)))
    requireRule(await canApprove(tx, actor, actor), 'FORBIDDEN')
}
