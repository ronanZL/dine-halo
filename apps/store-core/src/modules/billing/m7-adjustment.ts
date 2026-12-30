import { cents } from '@dinehalo/domain-primitives'
import { requireRule } from '../../platform/errors.ts'

type Principal = { billId: string; amount: number }

export interface PaidTransaction {
  method: 'cash' | 'card'
  paymentDayId: string
  /** True if any affected order has ended. */
  ended: boolean
  state: 'settled' | 'unresolved' | 'voided'
  allocations: readonly { billId: string; paid: number; refunded: number }[]
  /** Null means the employee has not yet confirmed a post-payment tip. */
  tip: number | null
  refundedTip: number
}

export type Adjustment =
  | { kind: 'tip'; amount: number }
  | { kind: 'void' }
  | { kind: 'refund'; principal: readonly Principal[]; tip: number }

// Preview only. Recheck against the current payment and verify approval before executing.
export function planAdjustment(payment: PaidTransaction, action: Adjustment, dayId: string | null) {
  requireRule(dayId && payment.state === 'settled', 'INVALID_STATE')
  const budgets = new Map<string, number>()
  let paid = 0
  let refunded = cents(payment.refundedTip) > 0
  for (const entry of payment.allocations) {
    requireRule(!budgets.has(entry.billId) && entry.paid > 0, 'INVALID_STATE')
    budgets.set(entry.billId, cents(cents(entry.paid) - cents(entry.refunded)))
    paid = cents(paid + entry.paid)
    refunded ||= entry.refunded > 0
  }
  requireRule(paid > 0, 'INVALID_STATE')
  const tip = cents(payment.tip ?? 0)
  const availableTip = cents(tip - payment.refundedTip)
  const total = cents(paid + tip)
  const restore: Principal[] = []

  if (action.kind === 'refund') {
    // Resolve any outstanding tip before locking the payment against future tip changes.
    requireRule(payment.tip !== null && cents(action.tip) <= availableTip, 'INVALID_STATE')
    let amount = action.tip
    for (const part of action.principal) {
      const remaining = budgets.get(part.billId)
      requireRule(
        remaining !== undefined && cents(part.amount) > 0 && part.amount <= remaining,
        'INVALID_STATE',
      )
      budgets.delete(part.billId)
      amount = cents(amount + part.amount)
    }
    requireRule(amount > 0, 'INVALID_STATE')
    return { dayId, needsApproval: true, delta: -amount, restore }
  }

  requireRule(dayId === payment.paymentDayId && !refunded, 'INVALID_STATE')
  if (action.kind === 'void') {
    requireRule(!payment.ended, 'INVALID_STATE')
    for (const [billId, amount] of budgets) restore.push({ billId, amount })
    return { dayId, needsApproval: true, delta: -total, restore }
  }

  requireRule(payment.method === 'card' && payment.tip !== action.amount, 'INVALID_STATE')
  const next = cents(paid + cents(action.amount))
  return { dayId, needsApproval: payment.tip !== null, delta: next - total, restore }
}
