export type Scenario = 'success' | 'decline' | 'timeout' | 'late' | 'lost'
export type M7Share = { billId: string; principal: number }
export type M7Op = {
  legacy?: boolean
  id: string
  paymentId: string
  dayId: string
  action: 'charge' | 'tip' | 'refund' | 'void'
  method: 'cash' | 'card'
  status: 'queued' | 'pending' | 'review' | 'succeeded' | 'notApplied'
  deviceId: string
  terminal: string
  actor: string
  at: string
  reason?: string
  approvedBy?: string
  shares: M7Share[]
  orderIds: string[]
  planId: string
  quote: string
  tip: number | null
  amount: number
  tendered: number
  change: number
  scenario: Scenario
  settlementId?: string
  resolution?: 'succeeded' | 'notApplied'
}
export type M7Totals = {
  cash: number
  card: number
  tips: number
  refunds: number
  voids: number
  net: number
  tendered: number
  change: number
}
export type M7State = {
  simulation: boolean
  ops: M7Op[]
  devices: Record<string, string>
  diningAfter: boolean
  quickAfter: boolean
  totals: M7Totals
}
