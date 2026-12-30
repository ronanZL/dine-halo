import { requireRule } from '../../platform/errors.ts'

// Principal only. Refunds do not reopen the bill. Voids reverse the original allocation.
type BillBalance = { due: number; paid: number; pending: number }
type Share = { billId: string; principal: number }
type Tender = { method: 'cash'; tendered: number; tip: number } | { method: 'card'; tip: number }

function cents(amount: number) {
  requireRule(Number.isSafeInteger(amount) && amount >= 0, 'INVALID')
  return amount
}

export function allocationBalance({ due, paid, pending }: BillBalance) {
  const unpaid = cents(cents(due) - cents(paid))
  const available = cents(unpaid - cents(pending))
  return { unpaid, available, locked: paid > 0 || pending > 0 }
}

// Resolve bills from the current transaction. Never accept a client-supplied balance.
export function planPayment(
  bills: ReadonlyMap<string, BillBalance>,
  shares: readonly Share[],
  tender: Tender,
) {
  const seen = new Set<string>()
  let principal = 0
  requireRule(shares.length > 0, 'INVALID')
  for (const share of shares) {
    const bill = bills.get(share.billId)
    requireRule(bill && !seen.has(share.billId) && cents(share.principal) > 0, 'INVALID')
    requireRule(share.principal <= allocationBalance(bill).available, 'PAID_LOCK')
    seen.add(share.billId)
    principal = cents(principal + share.principal)
  }
  const total = cents(principal + cents(tender.tip))
  const change = tender.method === 'cash' ? cents(cents(tender.tendered) - total) : 0
  return { principal, tip: tender.tip, total, change }
}
