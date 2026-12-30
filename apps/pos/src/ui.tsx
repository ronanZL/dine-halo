import { t as translate } from './translate.ts'
import { preferences } from './preferences.ts'
import { create } from 'zustand'
import { useEffect, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X, RefreshCw } from 'lucide-react'
import type { Action, OrderView } from '@dinehalo/contracts'
export const activeOrder = (o: OrderView) => o.status === 'draft' || o.status === 'sent'
import type { Store } from './api.ts'
export function orderLabel(order: OrderView) {
  return (
    order.tableId ??
    (order.collection?.name ? '自取' : order.mode === 'toGo' ? '外带' : '店内') +
      ' #' +
      String(order.pickup).padStart(3, '0')
  )
}
export type Page = 'pickup' | 'book' | 'quick' | 'floor' | 'kitchen' | 'history' | 'audit' | 'report'
type Navigation = {
  guard?: (() => boolean) | undefined
  page: Page
  orderId?: string | undefined
  go: (page: Page, orderId?: string) => void
}
export const useNav = create<Navigation>((set) => ({
  page: 'floor',
  go: (page, orderId) => set({ page, orderId }),
}))
export const money = (n: number) => '$' + Math.floor(n / 100) + '.' + String(n % 100).padStart(2, '0')
export { clockText as time } from './preferences.ts'
export const labels: Record<Action, string> = {
  takePayment: '混合收款',
  adjustPayment: '调整付款',
  paymentDevice: '刷卡机设置',
  paymentReview: '查单核对',
  settings: '修改门店设置',
  contact: '联系方式访问',
  pickup: '取餐处理',
  quick: '创建快单',
  changeMode: '切换用餐方式',
  saveMenu: '保存菜单草稿',
  activate: '激活菜单',
  override: '临时调整',
  adjust: '调量',
  discount: '优惠',
  endSwap: '结束换菜',
  openDay: '开启营业日',
  closeDay: '日结',
  seat: '开桌',
  guests: '调整人数',
  clearTables: '清台',
  moveTable: '转桌',
  mergeTables: '合桌',
  splitMode: '默认账单',
  saveSplit: '保存分账',
  payBills: '按账收款',
  confirmCash: '核对现金回执',
  assignPending: '付款归属',
  changeLimit: '大额找零阈值',
  notePaid: '内部备注',
  addOn: '新开续单',
  resetSplit: '重置分账',
  unmergeTables: '解除合桌',
  vacateTable: '部分腾桌',
  clearVacancy: '腾桌清台',
  resolveShared: '确认归属',
  handoff: '服务员交接',
  servicePolicy: '服务规则',
  continueDining: '续点',
  clearMode: '清台模式',
  cancelEmpty: '撤销空桌',
  add: '添加菜品',
  editPortion: '编辑菜品',
  holdPortion: '暂缓送厨',
  resumePortion: '恢复送厨',
  firePortion: '立即叫起',
  cancelPortion: '撤销菜品',
  cancelSent: '撤销已送订单',
  cancelDraft: '撤销未送订单',
  send: '提交厨房',
  cash: '现金结账',
}
export function countText(value: number, unit: '份' | '桌' | '单' | '分钟' | '项') {
  const singular = { 份: 'portion', 桌: 'table', 单: 'order', 分钟: 'minute', 项: 'item' }
  return (
    value + ' ' + (value === 1 && preferences().language === 'en' ? singular[unit] : translate(unit))
  )
}
export function HoldTime({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(timer)
  }, [])
  const minutes = Math.floor((now - Date.parse(since)) / 60000)
  return (
    <time dateTime={since}>
      {minutes < 1
        ? preferences().language === 'en'
          ? 'Less than a minute'
          : translate('不足 1 分钟')
        : countText(minutes, '分钟')}
    </time>
  )
}

export function HoldSummary({ order }: { order: OrderView }) {
  const holds = order.portions.flatMap((p) => (p.heldAt ? [p.heldAt] : [])).sort()
  const oldest = holds[0]
  return oldest ? (
    <span className="hold-summary">
      {translate('暂缓')} {countText(holds.length, '份')} ·{' '}
      <span className="whitespace-nowrap">
        {translate(holds.length > 1 && '最长 ')}
        <HoldTime since={oldest} />
      </span>
    </span>
  ) : null
}

export function Feedback({ api }: { api: Store }) {
  const { offline, error, uncertain, busy, refresh, submit } = api
  if (offline)
    return (
      <div role="alert">
        {translate('门店主机失联 · 暂停交易，当前数据可能已过期')}
        <button onClick={() => void refresh()}>
          <RefreshCw size={16} />
          {translate('重新连接')}
        </button>
      </div>
    )
  const target = uncertain ?? api.pendingCash
  if (api.station && target) {
    const missing = api.absent === target.commandId
    return (
      <div role="alert" className="flex flex-wrap gap-2 items-center break-all">
        <strong>
          {translate(labels[target.kind])} · {translate(missing ? '未提交' : '结果待查 · 请勿重复操作')}
        </strong>
        <small>{target.commandId}</small>
        {error && <span>{translate(error)}</span>}
        <button disabled={busy} onClick={() => void submit()}>
          {translate(missing ? '用原命令重试' : '核对原结果')}
        </button>
      </div>
    )
  }
  if (uncertain || api.pendingCash)
    return (
      <div role="alert">
        {translate(labels[(uncertain ?? api.pendingCash!).kind])}
        {translate('结果待查 · 请勿重复操作')}
        <button disabled={busy} onClick={() => void submit()}>
          {translate('用原命令重试')}
        </button>
      </div>
    )
  if (!error && api.handoffIds.length)
    return (
      <div role="alert" className="flex flex-wrap gap-2 items-center break-all">
        <strong>{translate('请交由有权限的员工核实')}</strong>
        <small>
          {translate('命令号')} · {api.handoffIds.join(' / ')}
        </small>
      </div>
    )
  return error ? (
    <div role="alert">
      {translate(error)}
      <button onClick={api.clear}>{translate('知道了')}</button>
    </div>
  ) : null
}
export function Modal({
  title,
  children,
  close,
  api,
}: {
  title: string
  children: ReactNode
  close: () => void
  api: Store
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !api.busy) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="modal" aria-describedby={undefined}>
          <div className="row">
            <Dialog.Title>{title}</Dialog.Title>
            {api.state?.m7?.simulation && <span className="badge warning">{translate('模拟支付')}</span>}
            {api.station && (
              <>
                <button
                  disabled={api.offline || api.busy || !!api.uncertain}
                  onClick={() => api.station?.manage()}
                >
                  {translate('员工与设备')}
                </button>
                <button onClick={api.station.lock}>{translate('锁屏')}</button>
              </>
            )}
            <Dialog.Close disabled={api.busy} aria-label={translate('关闭')}>
              <X />
            </Dialog.Close>
          </div>
          <Feedback api={api} />
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
