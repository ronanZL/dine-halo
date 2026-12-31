import { actionName, local, signed, paymentHistory } from '../payments.ts'
import { price } from '@dinehalo/pricing'
import type { Command, State } from '@dinehalo/contracts'
import { t } from '../translate.ts'
import { labels, money, orderLabel } from '../ui.tsx'
import { staffLabel } from './staff.ts'
import { dishName } from '../preferences.ts'

export type Scope = 'manager' | 'assistance' | 'receiver' | 'restock'
export type Preview = { manager?: boolean; amount?: number }
export type Review = {
  route: 'command' | 'contact' | 'm8'
  body: string
  scopes: Scope[]
  title: string
  lines: string[]
  fresh: (state: State) => boolean
}
function difference(before: unknown, after: unknown, path = ''): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  if (path.endsWith('logo')) return [t('门店标志已更改')]
  if (after && typeof after === 'object' && before && typeof before === 'object') {
    const a = before as Record<string, unknown>,
      b = after as Record<string, unknown>
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
      difference(a[key], b[key], path ? path + ' · ' + key : key),
    )
  }
  if (path === 'approvalMode') {
    const mode = (v: unknown) => t(v === 'strict' ? '严格' : v === 'tiered' ? '分级' : '宽松')
    return [t('改退菜审批模式') + ' · ' + mode(before) + ' → ' + mode(after)]
  }
  const display = (v: unknown) =>
    v == null ? '—' : JSON.stringify(v, (k, x) => (k === 'logo' ? '…' : x))
  return [path + '  ' + display(before) + ' → ' + display(after)]
}
export function commandReview(
  c: Command,
  state: State,
  actor: string,
  body: string,
  preview: Preview,
): Review | undefined {
  const order = 'orderId' in c ? state.orders.find((o) => o.id === c.orderId) : undefined
  const scopes: Scope[] = []
  const lines: string[] = []
  if (
    preview.manager ||
    [
      'settings',
      'activate',
      'saveMenu',
      'override',
      'adjust',
      'discount',
      'endSwap',
      'cancelSent',
    ].includes(c.kind) ||
    ((c.kind === 'send' || c.kind === 'firePortion') && c.scope) ||
    (c.kind === 'cancelPortion' && c.restock)
  )
    scopes.push('manager')
  if (c.kind === 'cancelPortion' && c.restock) scopes.push('restock')
  if (c.kind === 'handoff' && state.service?.handoff !== 'direct')
    scopes.push(state.service?.handoff === 'receiver' ? 'receiver' : 'manager')
  if (
    order?.sessionId &&
    order.server !== actor &&
    state.service?.assistance === 'approval' &&
    [
      'add',
      'editPortion',
      'cancelPortion',
      'holdPortion',
      'resumePortion',
      'send',
      'firePortion',
      'endSwap',
      'resolveShared',
    ].includes(c.kind)
  )
    scopes.push('assistance')
  if (!scopes.length) return
  if (c.kind === 'adjustPayment' || c.kind === 'paymentReview') {
    const op = state.m7?.ops.find(
      (o) => o.id === (c.kind === 'adjustPayment' ? c.paymentId : c.operationId),
    )
    if (op) {
      lines.push(
        op.paymentId,
        op.deviceId || t('现金'),
        actionName(op.action) + ' · ' + signed(op.amount),
      )
      if (c.kind === 'adjustPayment') {
        const current = paymentHistory(state.m7!.ops, op.id)
        lines.push(
          actionName(c.action) +
            ' · ' +
            signed(
              c.action === 'void'
                ? -current.net
                : c.action === 'tip'
                  ? c.tip - (current.tip ?? 0)
                  : -c.shares.reduce((sum, s) => sum + s.principal, c.tip),
            ),
        )
        for (const share of c.action === 'void' ? op.shares : c.shares)
          lines.push(t('账单') + ' ' + share.billId + ' · ' + money(share.principal))
        lines.push(actionName('tip') + ' · ' + money(c.action === 'void' ? (current.tip ?? 0) : c.tip))
      } else
        lines.push(
          c.operationId,
          c.result === 'succeeded'
            ? local('模拟查单成功', 'Simulate approved')
            : local('模拟明确未生效', 'Simulate not applied'),
        )
    }
  }
  if (order) {
    lines.push(t(orderLabel(order)) + ' · ' + order.id + ' · v' + order.version)
    if (order.server) lines.push(t('当前负责人') + ' · ' + staffLabel(state, order.server))
    const selected = order.portions.filter((p) =>
      c.kind === 'send' ? c.portionIds?.includes(p.id) : 'portionId' in c && p.id === c.portionId,
    )
    for (const p of selected)
      lines.push(
        dishName(p) + ' · ' + p.choices.map((x) => dishName(x)).join(' / ') + ' · ' + money(p.total),
      )
    if (c.kind === 'add' || c.kind === 'editPortion') {
      const offer = c.kind === 'add' ? state.menu.find((o) => o.code === c.code) : selected[0]?.offer
      const choices = c.choices
      lines.push(
        (offer ? dishName(offer) : '') +
          ' · ' +
          (offer?.groups
            .flatMap((g) => g.options.filter((o) => choices?.includes(o.id)).map((o) => dishName(o)))
            .join(' / ') ?? ''),
      )
      if (c.kind === 'add' && offer) {
        try {
          const quote = price(offer, c.choices, offer.tax ?? state.store.taxBps)
          lines.push(
            t('预计总额') + ' · ' + money(order.total) + ' → ' + money(order.total + quote.total),
          )
        } catch {
          lines.push(t('请核对选配'))
        }
      }
      if (c.kind === 'add' && c.note) lines.push(c.note)
    }
    if (c.kind === 'discount') {
      const bill = state.splits?.flatMap((p) => p.bills).find((b) => b.id === c.billId)
      lines.push(
        (bill ? t('账单') + ' ' + bill.number + ' ' + bill.name : c.portionId ? '' : t('整单')) +
          ' · ' +
          (c.mode === 'percent'
            ? c.value / 100 + '%'
            : c.mode === 'remove'
              ? t('撤销优惠')
              : money(c.value)),
      )
    }
    if (c.kind === 'cancelPortion') {
      if (c.swap) lines.push(t('换菜'))
      if (c.kitchen) lines.push(c.kitchen.join(' / '))
      if (c.restock)
        lines.push(
          t('返还原因') + ' · ' + c.restock.reason + ' · ' + (selected[0]?.units ?? 1) + ' ' + t('份'),
        )
    }
    const estimate = c.kind === 'add' || selected.some((p) => p.status === 'unsent')
    const due = estimate ? order.total : (order.check?.due ?? order.total)
    if (c.kind !== 'add')
      lines.push(
        t(!estimate && order.check ? '应收' : '预计总额') +
          ' · ' +
          money(due) +
          (preview.amount === undefined ? '' : ' → ' + money(preview.amount)),
      )
  }
  if (c.kind === 'handoff')
    for (const target of c.targets) {
      const s = state.dining?.sessions.find((v) => v.sessionId === target.sessionId)
      lines.push(
        (s?.tableId ?? target.sessionId) +
          ' · ' +
          staffLabel(state, s?.server) +
          ' → ' +
          staffLabel(state, c.server),
      )
    }
  if (c.kind === 'adjust') {
    const pool = state.catalog.pools.find((p) => p.id === c.pool)
    lines.push(
      c.pool +
        ' · ' +
        pool?.mode +
        ' ' +
        pool?.remaining +
        ' → ' +
        c.mode +
        ' ' +
        (c.mode === 'add' ? (pool?.remaining ?? 0) + c.amount : c.amount),
    )
  }
  if (c.kind === 'override')
    lines.push(
      c.target +
        ' · ' +
        c.channel +
        ' · ' +
        (c.remove ? t('恢复') : c.amount === null ? t('停售') : money(c.amount)) +
        ' · ' +
        c.minutes +
        t('分钟'),
    )
  if (c.kind === 'settings')
    lines.push(
      ...difference(
        { ...state.settings?.[0]?.data, approvalMode: state.store.approvalMode },
        { ...c.data, approvalMode: c.data.approvalMode ?? state.store.approvalMode },
      ),
    )
  if (c.kind === 'activate' || c.kind === 'saveMenu') {
    const previous = state.catalog.history.at(-1)?.products ?? []
    const ids = new Set([...previous, ...c.menu.products].map((p) => p.id))
    lines.push(t('当前版本') + ' ' + c.revision)
    for (const id of ids) {
      const before = previous.find((p) => p.id === id),
        after = c.menu.products.find((p) => p.id === id)
      lines.push(...difference(before, after, after?.code || before?.code || id))
    }
    lines.push(...difference(state.catalog.history.at(-1)?.fried, c.menu.fried, t('炒饭')))
  }
  if ('reason' in c && c.reason) lines.unshift(t('操作原因') + ' · ' + c.reason)
  return {
    body,
    route: 'command',
    scopes,
    title: t(labels[c.kind]),
    lines,
    fresh: (next) =>
      (c.kind !== 'adjustPayment' ||
        next.m7?.ops.filter((o) => o.paymentId === c.paymentId).length === c.revision) &&
      (c.kind !== 'paymentReview' ||
        !!next.m7?.ops.some(
          (o) => o.id === c.operationId && ['pending', 'review'].includes(o.status),
        )) &&
      (!order || next.orders.some((o) => o.id === order.id && o.version === order.version)) &&
      next.store.approvalMode === state.store.approvalMode &&
      next.service?.version === state.service?.version &&
      (c.kind !== 'handoff' ||
        c.targets.every((target) =>
          next.dining?.sessions.some(
            (s) =>
              s.sessionId === target.sessionId &&
              s.version === target.version &&
              s.orderVersion === target.orderVersion,
          ),
        )) &&
      (c.kind !== 'adjust' ||
        next.catalog.pools.some((p) => p.id === c.pool && p.version === c.version)) &&
      (c.kind !== 'settings' || next.settings?.[0]?.version === c.version) &&
      (!('revision' in c) || next.catalog.revision === state.catalog.revision),
  }
}
