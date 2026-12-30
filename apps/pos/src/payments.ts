import type { M7Op, State } from '@dinehalo/contracts'
import { money } from './ui.tsx'
import { preferences } from './preferences.ts'
import { t } from './translate.ts'

export function local(zh: string, en: string) {
  return preferences().language === 'en' ? en : t(zh)
}
export const signed = (amount: number) => (amount < 0 ? '−' + money(-amount) : money(amount))
export function unresolved(op: M7Op) {
  return ['pending', 'queued', 'review'].includes(op.status)
}
export function actionName(action: M7Op['action']) {
  return {
    charge: local('收款', 'Payment'),
    refund: local('退款', 'Refund'),
    void: local('撤销收款', 'Void payment'),
    tip: local('小费', 'Tip'),
  }[action]
}
export function statusName(status: M7Op['status']) {
  return {
    queued: local('已受理', 'Queued'),
    pending: local('待查', 'Pending verification'),
    review: local('回执冲突，保留待查', 'Conflicting receipt · on hold'),
    notApplied: local('未生效', 'Not applied'),
    succeeded: local('已成功', 'Succeeded'),
  }[status]
}
export function paymentHistory(ops: M7Op[], paymentId: string) {
  const related = ops.filter((o) => o.paymentId === paymentId)
  const applied = related.filter((o) => o.status === 'succeeded')
  const refunds = applied.filter((o) => o.action === 'refund')
  return {
    revision: related.length,
    tip: applied.findLast((o) => o.action === 'tip' || o.action === 'charge')?.tip ?? null,
    voided: applied.some((o) => o.action === 'void'),
    busy: related.some(unresolved),
    refunds,
    net: applied.reduce((n, o) => n + o.amount, 0),
  }
}
export function currentCharges(state: State, orderId: string) {
  const ops = state.m7?.ops ?? []
  const voided = new Set(
    ops.filter((o) => o.action === 'void' && o.status === 'succeeded').map((o) => o.paymentId),
  )
  return ops.filter(
    (o) =>
      o.orderIds.includes(orderId) &&
      o.action === 'charge' &&
      o.status !== 'notApplied' &&
      !voided.has(o.paymentId),
  )
}
export function principalFor(ops: M7Op[], billId: string) {
  return ops.reduce(
    (n, o) => n + o.shares.filter((s) => s.billId === billId).reduce((a, s) => a + s.principal, 0),
    0,
  )
}
export function closingIssues(ops: M7Op[]) {
  return ops.filter(
    (o) =>
      unresolved(o) ||
      (o.action === 'charge' &&
        o.status === 'succeeded' &&
        o.tip === null &&
        !ops.some(
          (a) =>
            a.paymentId === o.paymentId &&
            a.status === 'succeeded' &&
            (a.action === 'tip' || a.action === 'void'),
        )),
  )
}
export function mixedReceipt(state: State, id: string) {
  return state.m7?.ops.some((o) => !o.legacy && o.settlementId === id)
}
