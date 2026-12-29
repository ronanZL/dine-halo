import type { Version } from '@dinehalo/domain-primitives'
export type OrderAction =
  | 'changeMode'
  | 'discount'
  | 'endSwap'
  | 'add'
  | 'resolveShared'
  | 'editPortion'
  | 'holdPortion'
  | 'resumePortion'
  | 'firePortion'
  | 'cancelPortion'
  | 'cancelSent'
  | 'cancelDraft'
  | 'send'
  | 'cash'
  | 'cancelEmpty'
export type Status = 'draft' | 'sent' | 'paid' | 'cancelled'
// 'sent' denotes an open check. Any later additions start unsent.
const transitions: Record<OrderAction, Partial<Record<Status, Status>>> = {
  changeMode: { draft: 'draft' },
  discount: { sent: 'sent' },
  endSwap: { sent: 'sent' },
  resolveShared: { draft: 'draft', sent: 'sent' },
  add: { draft: 'draft', sent: 'sent' },
  editPortion: { draft: 'draft', sent: 'sent' },
  holdPortion: { draft: 'draft', sent: 'sent' },
  resumePortion: { draft: 'draft', sent: 'sent' },
  firePortion: { draft: 'sent', sent: 'sent' },
  cancelPortion: { draft: 'draft', sent: 'sent' },
  cancelSent: { sent: 'cancelled' },
  cancelDraft: { draft: 'cancelled' },
  send: { draft: 'sent', sent: 'sent' },
  cash: { sent: 'paid' },
  cancelEmpty: { draft: 'cancelled' },
}
export function transition(action: OrderAction, order: { status: Status; version: Version }) {
  const status = transitions[action][order.status]
  return status ? { status, version: (order.version + 1) as Version } : null
}
