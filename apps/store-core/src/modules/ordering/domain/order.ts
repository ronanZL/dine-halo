import type { Version } from '@dinehalo/domain-primitives'
export type OrderAction = 'add' | 'send' | 'cash' | 'cancelEmpty'
export type Status = 'draft' | 'sent' | 'paid' | 'cancelled'
const transitions: Record<OrderAction, [Status, Status]> = {
  add: ['draft', 'draft'],
  send: ['draft', 'sent'],
  cash: ['sent', 'paid'],
  cancelEmpty: ['draft', 'cancelled'],
}
export function transition(action: OrderAction, order: { status: Status; version: Version }) {
  const [from, to] = transitions[action]
  return order.status === from ? { status: to, version: (order.version + 1) as Version } : null
}
