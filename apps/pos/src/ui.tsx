import { create } from 'zustand'
import { useEffect, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X, RefreshCw } from 'lucide-react'
import type { Action, OrderView } from '@dinehalo/contracts'
export const activeOrder = (o: OrderView) => o.status === 'draft' || o.status === 'sent'
import type { Store } from './api.ts'
export type Page = 'floor' | 'kitchen' | 'history' | 'audit' | 'report'
type Navigation = {
  page: Page
  orderId?: string | undefined
  go: (page: Page, orderId?: string) => void
}
export const useNav = create<Navigation>((set) => ({
  page: 'floor',
  go: (page, orderId) => set({ page, orderId }),
}))
export const money = (n: number) => '$' + Math.floor(n / 100) + '.' + String(n % 100).padStart(2, '0')
export const time = (iso: string, zone: string) =>
  new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
export const labels: Record<Action, string> = {
  openDay: '开启营业日',
  closeDay: '日结',
  seat: '开桌',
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
export function HoldTime({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(timer)
  }, [])
  const minutes = Math.floor((now - Date.parse(since)) / 60000)
  return <time dateTime={since}>{minutes < 1 ? '不足 1 分钟' : minutes + ' 分钟'}</time>
}

export function HoldSummary({ order }: { order: OrderView }) {
  const holds = order.portions.flatMap((p) => (p.heldAt ? [p.heldAt] : [])).sort()
  const oldest = holds[0]
  return oldest ? (
    <span className="hold-summary">
      暂缓 {holds.length} 份 ·{' '}
      <span className="whitespace-nowrap">
        {holds.length > 1 && '最长 '}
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
        门店主机失联 · 暂停交易，当前数据可能已过期
        <button onClick={() => void refresh()}>
          <RefreshCw size={16} />
          重新连接
        </button>
      </div>
    )
  if (uncertain)
    return (
      <div role="alert">
        {labels[uncertain.kind]}结果待查 · 请勿重复操作
        <button disabled={busy} onClick={() => void submit()}>
          用原命令重试
        </button>
      </div>
    )
  return error ? (
    <div role="alert">
      {error}
      <button onClick={api.clear}>知道了</button>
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
            <Dialog.Close disabled={api.busy} aria-label="关闭">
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
