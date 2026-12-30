import { t as translate } from './translate.ts'
import { useState, useEffect, useRef } from 'react'
import { Phone, Copy } from 'lucide-react'
import {
  demoManager,
  messages,
  normalizePhone,
  type ContactResult,
  type ContactRequest,
  type OrderView,
} from '@dinehalo/contracts'
import type { Store } from './api.ts'
import { Modal, orderLabel } from './ui.tsx'

export async function contact(input: ContactRequest, api: Store): Promise<ContactResult> {
  try {
    const body = JSON.stringify(input, (k, v) =>
      api.station && ['terminal', 'approvedBy', 'actor'].includes(k) ? undefined : v,
    )
    let approvalId: string | undefined
    if (api.station && 'orderId' in input) {
      const order = api.state?.orders.find((o) => o.id === input.orderId)
      if (!order) return { error: 'CONTACT_UNAVAILABLE' }
      approvalId = await api.approvalFlow.request({
        route: 'contact',
        body,
        scopes: ['manager'],
        title: translate(input.action === 'view' ? '查看完整号码' : '复制号码'),
        lines: [
          orderLabel(order) + ' · ' + order.id,
          '(***) ***-' + order.collection?.tail,
          translate('仅用于核对本单或通知取餐。查看和复制都会记录在审计中。'),
        ],
        fresh: (state) => state.orders.some((o) => o.id === order.id && o.version === order.version),
      })
      if (!approvalId) return {}
    }
    const res = await api.access('/api/contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(approvalId ? { 'X-Approval-Id': approvalId } : {}),
      },
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    const result = await res.json()
    return res.ok || typeof result.error === 'string' ? result : { error: 'CONTACT_UNAVAILABLE' }
  } catch {
    return { error: 'CONTACT_UNAVAILABLE' }
  }
}
export function usePhoneSearch(q: string, api: Store) {
  const phone = normalizePhone(q)
  const [result, set] = useState<{ phone: string; ids?: string[] | undefined }>()
  const active = !!api.state?.capabilities?.contacts && !api.offline
  const terminal = api.terminal
  useEffect(() => {
    if (!phone || !active) {
      set(undefined)
      return
    }
    let stopped = false
    const timer = setTimeout(async () => {
      const { ids } = await contact({ action: 'search', phone, terminal }, api)
      if (!stopped) set({ phone, ids })
    }, 300)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [phone, active, terminal, api.state?.orders])
  if (!phone) return null
  if (!active) return { ids: [], hint: '暂不可用，请用尾号查找' }
  if (result?.phone !== phone) return { ids: [], hint: '正在查找号码…' }
  return { ids: result.ids ?? [], hint: result.ids ? '' : '查找失败，请用尾号查找' }
}
export function ContactButton({
  api,
  order,
  urgent = false,
}: {
  api: Store
  order: OrderView
  urgent?: boolean
}) {
  const [show, set] = useState(false)
  const c = order.collection
  if (!c?.tail) return null
  if (!c.contact) return <small>{translate('仅有尾号，无法回拨')}</small>
  if (!api.state?.capabilities?.contacts)
    return <small>{translate('联系方式暂不可用，请检查门店密钥')}</small>
  return (
    <>
      <button className={'call-button' + (urgent ? ' late' : '')} onClick={() => set(true)}>
        <Phone size={17} />
        {translate('联系顾客')}
      </button>
      {show && !api.offline && (
        <ContactDialog key={order.version} api={api} order={order} close={() => set(false)} />
      )}
    </>
  )
}
function ContactDialog({ api, order, close }: { api: Store; order: OrderView; close: () => void }) {
  const [approved, approve] = useState(false)
  const [phone, reveal] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, tell] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (!phone) return
    const hide = () => {
      reveal('')
      approve(false)
      tell('号码已隐藏')
    }
    const timer = setTimeout(hide, 30000)
    // The selection may start outside the dialog (Ctrl+A). Only the explicit
    // copy action below can request clipboard access for a displayed number.
    const blockCopy = (event: Event) => event.preventDefault()
    if (api.station) document.addEventListener('copy', blockCopy, true)
    document.addEventListener('visibilitychange', hide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('copy', blockCopy, true)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [phone, api.station])
  async function request(action: 'view' | 'copy') {
    if (busy || (!api.station && !approved) || api.offline) return
    setBusy(true)
    tell('')
    const result = await contact(
      {
        action,
        orderId: order.id,
        version: order.version,
        ...(api.station ? {} : { approvedBy: demoManager as typeof demoManager }),
        terminal: api.terminal,
      },
      api,
    )
    if (!alive.current) return
    setBusy(false)
    if (document.hidden) {
      approve(false)
      reveal('')
      return
    }
    if (api.station && !result.phone && !result.error) return
    if (!result.phone || result.error) {
      tell(messages[result.error ?? 'CONTACT_UNAVAILABLE'])
      reveal('')
      return
    }
    if (action === 'view') reveal(result.phone)
    else
      try {
        await navigator.clipboard.writeText(result.phone)
        tell('已复制，请妥善管理剪贴板')
      } catch {
        tell(api.station ? '复制失败，请重新申请复制' : '复制失败，请手动选择号码复制')
      }
    void api.refresh()
  }
  return (
    <Modal title={translate(orderLabel(order) + ' · 联系顾客')} api={api} close={close}>
      <div className="booking">
        <p className="break-all">
          {order.collection?.name} · (***) ***-{order.collection?.tail} {translate('· 批次')}{' '}
          {order.dayId.slice(0, 6)}
        </p>
        <p>{translate('仅用于核对本单或通知取餐。查看和复制都会记录在审计中。')}</p>
        {phone ? (
          <>
            <strong
              className={api.station ? 'text-3xl select-none' : 'text-3xl select-text'}
              onContextMenu={(e) => {
                if (api.station) e.preventDefault()
              }}
              onDragStart={(e) => {
                if (api.station) e.preventDefault()
              }}
            >
              {phone}
            </strong>
            <small>{translate('30 秒后或切换标签页时隐藏')}</small>
          </>
        ) : (
          !api.station && (
            <label className="contact-consent">
              <input
                type="checkbox"
                checked={approved}
                disabled={busy}
                onChange={(e) => approve(e.target.checked)}
              />
              {translate('演示经理批准')}
            </label>
          )
        )}
        {notice && <p role="status">{translate(notice)}</p>}
        <div className="row">
          <button className="secondary" onClick={close}>
            {translate('返回')}
          </button>
          <button
            className="primary"
            disabled={busy || (!api.station && !approved) || !!api.uncertain}
            onClick={() => void request(phone ? 'copy' : 'view')}
          >
            {phone ? (
              <>
                <Copy size={17} />
                {translate('复制号码')}
              </>
            ) : (
              translate('查看完整号码')
            )}
          </button>
        </div>
      </div>
    </Modal>
  )
}
