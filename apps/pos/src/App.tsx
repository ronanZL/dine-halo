import type { KitchenTarget } from './kitchen/Board.tsx'
import { SettingsAccess } from './identity/SettingsAccess.ts'
import './ops.css'
import { LanguageMenu } from './LanguageMenu.tsx'
import { M8 } from './M8.tsx'
import { M9, useWebAlerts } from './M9.tsx'
import { M10 } from './M10.tsx'
import { PaymentCenter, tipsDue } from './Payments.tsx'
import { closingIssues, local, signed, statusName } from './payments.ts'
import { ReceiptLookup } from './identity/ReceiptLookup.tsx'
import { AuditSearch } from './identity/AuditSearch.tsx'
import * as Dialog from '@radix-ui/react-dialog'
import { t as translate } from './translate.ts'
import { useContext, useRef, useEffect, useState } from 'react'
import {
  Wallet,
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
import { KitchenProgress } from './kitchen/Progress.tsx'
const sections = [
  ['floor', '堂食', LayoutGrid],
  ['pickup', '取餐', ShoppingBag],
  ['kitchen', '厨房', ChefHat],
  ['history', '订单', ReceiptText],
  ['drawer', '钱箱', Wallet],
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
export function App({
  disconnected = false,
  openKitchen,
}: {
  disconnected?: boolean
  openKitchen?: (target: KitchenTarget) => void
}) {
  const access = useContext(SettingsAccess)
  const [demoSettings, setDemo] = useState(false)
  const settings = access ? access.pane !== null : demoSettings
  function openSettings(open: boolean) {
    if (access) access.select(open ? -1 : null)
    else setDemo(open)
  }
  const leave = useRef<((next: () => void) => boolean) | null>(null)
  const approved = useRef(false)
  const [payments, showPayments] = useState<false | 'all' | 'tips'>(false)
  const [receipts, showReceipts] = useState(false)
  usePreferences()
  const api = useStore(disconnected)
  const alerts = useWebAlerts(api)
  const [report, setReport] = useState('营业概览')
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
            (receipt.change === undefined ? '' : translate(' · 找零 ') + money(receipt.change)),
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
  useEffect(() => {
    if (station && api.blind && page !== 'drawer') go('drawer')
  }, [station, api.blind, page, go])
  if (resume) return resume
  if (station && api.blind)
    return (
      <M8
        api={api}
        close={() => {
          go('drawer')
          void api.refresh()
        }}
      />
    )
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
  const dueTips = station && station.session.role !== 'server' ? tipsDue(state).length : 0
  const recent = state.m7?.ops.find((o) => o.id === notice)
  const order = state.orders.find((o) => o.id === orderId && activeOrder(o))
  function navigate(target: typeof page) {
    if (useNav.getState().guard?.() === false) return
    api.clear()
    setNotice('')
    setReport('营业概览')
    go(target)
  }
  return (
    <div className="shell">
      <nav
        onClickCapture={(e) => {
          if (!settings || !station) return
          const target = (e.target as Element).closest('button')
          if (!target || target.hasAttribute('data-settings')) {
            e.stopPropagation()
            return
          }
          if (
            !approved.current &&
            leave.current?.(() => {
              approved.current = true
              try {
                target.click()
              } finally {
                approved.current = false
              }
            }) === false
          ) {
            e.stopPropagation()
            return
          }
          openSettings(false)
        }}
      >
        <div className="logo" aria-live="polite" aria-atomic="true">
          {alerts && alerts.pendingOrders > 0 ? (
            <button
              data-testid="web-alert"
              className="web-alert"
              disabled={offline || busy || !!uncertain}
              onClick={() => navigate('web')}
            >
              {local('网页待确认', 'Web orders')} <strong>{alerts.pendingOrders}</strong>
            </button>
          ) : (
            <>
              <svg width="48" height="42" viewBox="0 0 48 42" fill="none" aria-hidden>
                <ellipse cx="24" cy="10" rx="16" ry="6" stroke="#88e3bf" strokeWidth="3" />
                <path d="M4 20h40a20 18 0 0 1-40 0" fill="#fff" />
                <rect x="15" y="37" width="18" height="3" rx="1.5" fill="white" />
              </svg>
              DineHalo
            </>
          )}
        </div>
        {sections
          .filter(([p]) =>
            !station
              ? p !== 'drawer'
              : station.manager ||
                (!['audit', 'report'].includes(p) &&
                  !(p === 'pickup' && station.session.role === 'server')),
          )
          .map(([p, label, Icon]) => (
            <button
              key={p}
              aria-current={
                !settings &&
                (p === page ||
                  (p === 'history' && ['platform', 'web'].includes(page)) ||
                  (p === 'pickup' && page === 'dispatch') ||
                  (p === 'pickup' && page === 'book') ||
                  (p === 'floor' && page === 'quick'))
                  ? 'page'
                  : undefined
              }
              onClick={() =>
                navigate(
                  p === 'history' && state.dispatchFirst && station && station.session.role !== 'server'
                    ? 'platform'
                    : p,
                )
              }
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
          data-settings="true"
          aria-label={translate('设置')}
          aria-current={settings ? 'page' : undefined}
          onClick={() => {
            api.clear()
            openSettings(true)
          }}
        >
          {station?.manager && alerts?.update ? (
            <span className="menu-alert" role="status" data-testid="menu-alert">
              {local('菜单更新', 'Menu update')}
            </span>
          ) : (
            <Settings size={23} />
          )}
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
      <main className={settings && station ? 'show-center' : ''}>
        {payments && state.m7 && (
          <PaymentCenter tipsOnly={payments === 'tips'} api={api} close={() => showPayments(false)} />
        )}
        {receipts && <ReceiptLookup api={api} close={() => showReceipts(false)} />}
        {settings && <SettingsPanel api={api} leave={leave} close={() => openSettings(false)} />}{' '}
        {manage && <Management api={api} close={() => setManage(false)} />}
        <header className="row">
          <div className="flex items-center gap-4 store-names">
            {state.settings?.[0]?.data.logo && <img src={state.settings[0].data.logo} alt="Logo" />}
            <h2>{state.store.zh}</h2>
            <span className="muted">{state.store.en}</span>
            <span className={day ? 'badge' : 'badge neutral'}>
              {translate(day ? translate('营业中 · ') + dateText(day.date) : translate('未营业'))}
            </span>
          </div>
          <div className="flex items-center gap-5 pos-actions">
            {dueTips > 0 && (
              <button
                className="badge warning m7-access"
                disabled={offline || busy || !!uncertain}
                onClick={() => {
                  api.clear()
                  showPayments('tips')
                }}
              >
                {local('待补小费', 'Tips due')} {dueTips}
              </button>
            )}
            {state.m7 && (
              <button
                className={state.m7.simulation ? 'badge warning m7-access' : 'badge m7-access'}
                aria-label={local('收款管理', 'Payments')}
                onClick={() => {
                  api.clear()
                  showPayments('all')
                }}
              >
                {state.m7.simulation && <small>{translate('模拟支付')} · </small>}
                {local('收款管理', 'Payments')}{' '}
                {closingIssues(state.m7.ops).filter((o) => o.status !== 'succeeded').length || ''}
              </button>
            )}
            {station && (
              <button
                className="drawer-status"
                disabled={offline || busy || !!uncertain}
                onClick={() => navigate('drawer')}
                title={state.drawer?.account || translate('钱箱')}
              >
                <Wallet size={16} />
                <span>
                  {state.drawer?.account
                    ? state.drawer.account +
                      ' · ' +
                      translate(
                        { active: '当班', counting: '清点中', review: '待复核', handoff: '待交接' }[
                          state.drawer.stage
                        ] ?? '当班',
                      )
                    : local('钱箱 · 未开班', 'No open shift')}
                </span>
              </button>
            )}
            <span className={offline ? 'warning' : 'online'}>
              {translate(offline ? '主机失联' : busy ? '提交中…' : '主机在线')}
            </span>
            {station ? (
              <button
                disabled={offline || busy || !!uncertain}
                onClick={() => (station.manager && access ? access.select(9) : station.manage())}
              >
                {translate('员工与设备')}
              </button>
            ) : (
              <Clock zone={state.store.zone} />
            )}
            {station && !settings && <LanguageMenu />}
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
        {station && openKitchen && state.kitchenAlerts && (
          <div role="status" className="row kitchen-alerts">
            <strong>{translate('厨房')}</strong>
            {(
              [
                ['warning', '预警'],
                ['overdue', '超时'],
                ['notices', '改退'],
                ['printing', '打印异常'],
              ] as const
            ).map(([target, label]) => {
              const count = state.kitchenAlerts?.[target]
              if (!count) return null
              const restricted = target === 'printing' && !station.manager
              return (
                <button
                  className="kitchen-alert"
                  key={target}
                  disabled={restricted || offline || busy || !!uncertain}
                  title={restricted ? translate('仅限经理处理') : undefined}
                  onClick={() => openKitchen(target)}
                >
                  {translate(label)} {count}
                </button>
              )
            })}
            <button
              className="secondary"
              disabled={offline || busy || !!uncertain}
              onClick={() => openKitchen('all')}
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
        {station && (
          <div className="work-tabs">
            {['history', 'web', 'platform'].includes(page) && station.session.role !== 'server' && (
              <>
                <button aria-pressed={page === 'history'} onClick={() => navigate('history')}>
                  {translate('订单')}{' '}
                </button>
                <button aria-pressed={page === 'web'} onClick={() => navigate('web')}>
                  {translate('网页订单')}{' '}
                </button>
                <button aria-pressed={page === 'platform'} onClick={() => navigate('platform')}>
                  {translate('平台订单')}{' '}
                </button>
              </>
            )}
            {['pickup', 'dispatch'].includes(page) && (
              <>
                <button aria-pressed={page === 'pickup'} onClick={() => navigate('pickup')}>
                  {translate('取餐列表')}{' '}
                </button>
                <button aria-pressed={page === 'dispatch'} onClick={() => navigate('dispatch')}>
                  {translate('配送')}{' '}
                </button>
              </>
            )}
            {page === 'report' &&
              [
                '营业概览',
                '销售明细',
                '支付明细',
                '员工业绩',
                '小费报表',
                '费用与成本',
                '班次报告',
                '日结管理',
              ].map((label) => (
                <button
                  key={translate(label)}
                  aria-pressed={report === label}
                  onClick={() => setReport(label)}
                >
                  {label}
                </button>
              ))}
          </div>
        )}
        <fieldset
          key={api.recovered?.command.commandId}
          className="stage"
          disabled={busy || offline || !!uncertain}
        >
          {station && page === 'drawer' ? (
            <M8 covered={settings} api={api} close={() => navigate('floor')} />
          ) : station && page === 'report' && !['营业概览', '日结管理'].includes(report) ? (
            <M8 section="reports" api={api} report={report} close={() => setReport('营业概览')} />
          ) : station && station.session.role !== 'server' && page === 'web' ? (
            <div className="ops-panel">
              <M9 api={api} />
            </div>
          ) : station &&
            station.session.role !== 'server' &&
            (page === 'platform' || page === 'dispatch') ? (
            <div className="ops-panel">
              <h2>{page === 'dispatch' ? translate('配送管理') : translate('平台订单')}</h2>
              <M10
                delivery={page === 'dispatch'}
                key={page}
                api={api}
                close={() => {
                  void api.refresh()
                }}
              />
            </div>
          ) : page === 'pickup' ? (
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
          ) : page === 'kitchen' ? (
            <KitchenProgress state={state} />
          ) : page === 'audit' && station?.manager ? (
            <AuditSearch access={station.access} />
          ) : (
            <Records
              settlement={page === 'report' && report === '日结管理'}
              state={state}
              api={api}
              page={page === 'report' || page === 'audit' ? page : 'history'}
            />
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
