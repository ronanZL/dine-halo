import { PaymentCenter } from './Payments.tsx'
import { closingIssues, local, signed, statusName } from './payments.ts'
import { ReceiptLookup } from './identity/ReceiptLookup.tsx'
import { AuditSearch } from './identity/AuditSearch.tsx'
import * as Dialog from '@radix-ui/react-dialog'
import { t as translate } from './translate.ts'
import { useEffect, useState } from 'react'
import {
  Settings,
  LayoutGrid,
  ChefHat,
  ReceiptText,
  ClipboardList,
  ChartNoAxesCombined,
  Monitor,
  UserRound,
  Check,
  Clock3,
  Utensils,
  ShoppingBag,
} from 'lucide-react'
import { Floor } from './Floor.tsx'
import { Actor } from './Service.tsx'
import { PayDialog } from './Collections.tsx'
import type { SplitPlan } from '@dinehalo/contracts'
import { useResume, useStation } from './identity/Station.tsx'
import { useStore } from './api.ts'
import { Feedback, money, time, useNav, labels, activeOrder } from './ui.tsx'
import { SettingsPanel } from './Settings.tsx'
import { usePreferences, dateText } from './preferences.ts'
import { Management } from './Menu.tsx'
import { Pickup } from './Pickup.tsx'
import { Quick } from './Quick.tsx'
import { Order } from './Order.tsx'
import { Records } from './Records.tsx'
const sections = [
  ['floor', '堂食', LayoutGrid],
  ['pickup', '取餐', ShoppingBag],
  ['kitchen', '厨房', ChefHat],
  ['history', '订单', ReceiptText],
  ['audit', '审计', ClipboardList],
  ['report', '营业', ChartNoAxesCombined],
] as const
function Clock({ zone }: { zone: string }) {
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <span className="flex items-center gap-2">
      <Clock3 size={17} />
      {time(now.toISOString(), zone)}
    </span>
  )
}
export function App({ disconnected = false }: { disconnected?: boolean }) {
  const [payments, showPayments] = useState(false)
  const [receipts, showReceipts] = useState(false)
  usePreferences()
  const [settings, openSettings] = useState(false)
  const api = useStore(disconnected)
  const { state, offline, busy, uncertain } = api
  const { page, go, orderId } = useNav()
  const station = useStation()
  const resume = useResume(state, page, orderId)
  const [manage, setManage] = useState(false)
  const [notice, setNotice] = useState('')
  const [pay, setPay] = useState<SplitPlan>()
  useEffect(() => {
    if (!api.recovered) return
    const { command, receipt } = api.recovered
    if (api.station) {
      showPayments(false)
      setManage(false)
      openSettings(false)
      showReceipts(false)
    }
    setPay(undefined)
    setNotice(
      command.kind === 'takePayment' || command.kind === 'adjustPayment'
        ? receipt.entityId
        : labels[command.kind] +
            '已确认' +
            (receipt.change === undefined ? '' : ' · 找零 ' + money(receipt.change)),
    )
    if (command.kind === 'pickup') go('pickup')
    else if (
      'orderId' in command ||
      command.kind === 'continueDining' ||
      command.kind === 'seat' ||
      command.kind === 'quick'
    )
      go('floor', receipt.entityId)
  }, [api.recovered, go])
  if (resume) return resume
  if (!state)
    return (
      <div className="grid min-h-screen place-content-center">
        <h1>{translate('DineHalo · 松庭小馆')}</h1>
        {station && (
          <button className="secondary" onClick={station.lock}>
            {translate('锁屏')}
          </button>
        )}
        {offline ? <Feedback api={api} /> : <p>{translate('正在连接门店主机…')}</p>}
      </div>
    )
  const day = state.days.find((d) => !d.closed)
  const recent = state.m7?.ops.find((o) => o.id === notice)
  const order = state.orders.find((o) => o.id === orderId && activeOrder(o))
  function navigate(target: typeof page) {
    if (useNav.getState().guard?.() === false) return
    api.clear()
    setNotice('')
    go(target)
  }
  return (
    <div className="shell">
      <nav>
        <div className="logo">
          <svg width="48" height="42" viewBox="0 0 48 42" fill="none" aria-hidden>
            <ellipse cx="24" cy="10" rx="16" ry="6" stroke="#88e3bf" strokeWidth="3" />
            <path d="M4 20h40a20 18 0 0 1-40 0" fill="#fff" />
            <rect x="15" y="37" width="18" height="3" rx="1.5" fill="white" />
          </svg>
          DineHalo
        </div>
        {sections
          .filter(
            ([p]) =>
              !station ||
              station.manager ||
              (!['audit', 'report'].includes(p) &&
                !(p === 'pickup' && station.session.role === 'server')),
          )
          .map(([p, label, Icon]) => (
            <button
              key={p}
              aria-current={
                p === page || (p === 'pickup' && page === 'book') || (p === 'floor' && page === 'quick')
                  ? 'page'
                  : undefined
              }
              onClick={() => navigate(p)}
            >
              <Icon size={24} />
              {translate(label)}
            </button>
          ))}
        {(!station || station.manager) && (
          <button
            onClick={() => {
              api.clear()
              setManage(true)
            }}
          >
            <Utensils size={23} />
            {translate('菜单管理')}
          </button>
        )}
        <button
          onClick={() => {
            api.clear()
            openSettings(true)
          }}
        >
          <Settings size={23} />
          {translate('设置')}
        </button>
        {station && station.session.role !== 'server' && (
          <button
            aria-label={translate('异常交易核对')}
            title={translate('异常交易核对')}
            disabled={offline || busy || !!uncertain}
            onClick={() => showReceipts(true)}
          >
            <ReceiptText size={22} className="shrink-0" />
            {translate('异常核对')}
          </button>
        )}
        <div className="mt-auto grid justify-items-center gap-1 pb-5 text-sm">
          <Monitor size={20} />
          {station ? (
            <button onClick={station.logout}>{translate('退出登录')}</button>
          ) : (
            translate('演示终端')
          )}
        </div>
      </nav>
      <main>
        {payments && state.m7 && <PaymentCenter api={api} close={() => showPayments(false)} />}
        {receipts && <ReceiptLookup api={api} close={() => showReceipts(false)} />}
        {settings && <SettingsPanel api={api} close={() => openSettings(false)} />}
        {manage && <Management api={api} close={() => setManage(false)} />}
        <header className="row">
          <div className="flex items-center gap-4 store-names">
            {state.settings?.[0]?.data.logo && <img src={state.settings[0].data.logo} alt="Logo" />}
            <h2>{state.store.zh}</h2>
            <span className="muted">{state.store.en}</span>
            <span className={day ? 'badge' : 'badge neutral'}>
              {translate(day ? '营业中 · ' + dateText(day.date) : '未营业')}
            </span>
          </div>
          <div className="flex items-center gap-5">
            {state.m7 && (
              <button
                className={state.m7.simulation ? 'badge warning m7-access' : 'badge m7-access'}
                aria-label={state.m7.simulation ? translate('模拟支付') : local('收款管理', 'Payments')}
                onClick={() => {
                  api.clear()
                  showPayments(true)
                }}
              >
                {state.m7.simulation ? translate('模拟支付') : local('收款管理', 'Payments')}{' '}
                {closingIssues(state.m7.ops).length || ''}
              </button>
            )}
            <span className={offline ? 'warning' : 'online'}>
              {translate(offline ? '主机失联' : busy ? '提交中…' : '主机在线')}
            </span>
            {station ? (
              <button disabled={offline || busy || !!uncertain} onClick={() => station.manage()}>
                {translate('员工与设备')}
              </button>
            ) : (
              <Clock zone={state.store.zone} />
            )}
            <span className="flex items-center gap-2">
              <UserRound size={18} />
              {station ? (
                <button className="id-actor" title={station.session.displayName} onClick={station.lock}>
                  {station.session.displayName} · {translate('锁屏')}
                </button>
              ) : state.service ? (
                <Actor api={api} />
              ) : (
                translate('林 · 演示')
              )}
            </span>
          </div>
        </header>
        <Feedback api={api} />
        {station && state.kitchenAlerts && (
          <div role="status" className="row bg-orange-50 px-6 py-2">
            <strong className="warning">
              {translate('厨房')} · {translate('预警')} {state.kitchenAlerts.warning} ·{' '}
              {translate('超时')} {state.kitchenAlerts.overdue} · {translate('改退')}{' '}
              {state.kitchenAlerts.notices} · {translate('打印异常')} {state.kitchenAlerts.printing}
            </strong>
            <button
              className="secondary"
              disabled={offline || busy || !!uncertain}
              onClick={() => station.manage()}
            >
              {translate('查看厨房')}
            </button>
          </div>
        )}
        {state.settings?.[0]?.data.rules.some((r) => r.productId === '') && (
          <div role="alert" className="row bg-orange-50 px-6 py-2">
            <strong className="warning">
              {translate('请重新分配商品税率')} ·{' '}
              {state.settings[0].data.rules
                .filter((r) => r.productId === '')
                .map((r) => r.code)
                .join(', ')}
            </strong>
            <button className="secondary" onClick={() => openSettings(true)}>
              {translate('税率设置')}
            </button>
          </div>
        )}
        {notice && (
          <div role="status" className="notice row">
            <span>
              <Check className="inline" />{' '}
              {recent
                ? (recent.method === 'cash' ? translate('现金') : translate('模拟支付')) +
                  ' · ' +
                  statusName(recent.status) +
                  ' · ' +
                  signed(recent.amount) +
                  (recent.method === 'cash'
                    ? ' · ' + translate('找零') + ' ' + money(recent.change)
                    : '')
                : translate(notice)}
            </span>
            <button onClick={() => setNotice('')}>{translate('完成')}</button>
          </div>
        )}
        <fieldset
          key={api.recovered?.command.commandId}
          className="stage"
          disabled={busy || offline || !!uncertain}
        >
          {page === 'pickup' ? (
            <Pickup api={api} state={state} notify={setNotice} />
          ) : (page === 'quick' || page === 'book') && day && state.capabilities?.quickOrders ? (
            <Quick startBooking={page === 'book'} key={day.id} dayId={day.id} state={state} api={api} />
          ) : page === 'floor' || page === 'quick' || page === 'book' ? (
            order ? (
              <Order
                key={order.id}
                order={order}
                state={state}
                api={api}
                notify={setNotice}
                pay={setPay}
              />
            ) : (
              <Floor key={day?.id} state={state} api={api} clear={() => setNotice('')} />
            )
          ) : page === 'audit' && station?.manager ? (
            <AuditSearch access={station.access} />
          ) : (
            <Records state={state} api={api} page={page} />
          )}
        </fieldset>
        {pay && <PayDialog api={api} initial={pay} close={() => setPay(undefined)} notify={setNotice} />}
        {station && api.change !== undefined && (
          <Dialog.Root open>
            <Dialog.Portal>
              <Dialog.Overlay className="overlay" />
              <Dialog.Content className="modal" aria-describedby={undefined}>
                <Dialog.Title>
                  {translate('请确认找零')} · {money(api.change)}
                </Dialog.Title>
                <button className="primary" onClick={() => station.complete('cash')}>
                  {translate('确认找零并锁屏')}
                </button>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        )}
        {api.approvalFlow.dialog}
      </main>
    </div>
  )
}
