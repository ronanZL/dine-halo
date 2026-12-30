const delays = [5_000, 15_000, 30_000] as const

export type PrintRetryState =
  | { outcome: 'unknown' | 'submitted' }
  | {
      outcome: 'unsent'
      kind: 'production' | 'change'
      committedAt: number
      firstFailureAt: number
      lastSlot: 0 | 1 | 2 | 3
      started: boolean
      obsolete: boolean
      delivered: boolean
      earlierUnresolved: boolean
    }

type PrintRetryDecision =
  | { action: 'verify' | 'blocked' }
  | {
      action: 'stop'
      reason: 'submitted' | 'expired' | 'started' | 'obsolete' | 'delivered' | 'exhausted'
    }
  | { action: 'wait'; until: number }
  | { action: 'retry'; slot: 1 | 2 | 3 }

// Times are in milliseconds. Persist the selected slot with the claim, even when polling skipped earlier slots.
export function decidePrintRetry(ticket: PrintRetryState, now: number): PrintRetryDecision {
  if (ticket.outcome === 'unknown') return { action: 'verify' }
  if (ticket.outcome !== 'unsent') return { action: 'stop', reason: 'submitted' }
  if (ticket.obsolete) return { action: 'stop', reason: 'obsolete' }
  if (ticket.delivered) return { action: 'stop', reason: 'delivered' }
  if (ticket.kind === 'production' && ticket.started) return { action: 'stop', reason: 'started' }
  const expiresAt = ticket.committedAt + 120_000
  if (now >= expiresAt) return { action: 'stop', reason: 'expired' }
  if (ticket.lastSlot === 3) return { action: 'stop', reason: 'exhausted' }
  if (ticket.earlierUnresolved) return { action: 'blocked' }

  const elapsed = now - ticket.firstFailureAt
  for (const slot of [3, 2, 1] as const) {
    if (slot > ticket.lastSlot && elapsed >= delays[slot - 1]!) return { action: 'retry', slot }
  }
  return { action: 'wait', until: Math.min(expiresAt, ticket.firstFailureAt + delays[ticket.lastSlot]) }
}
