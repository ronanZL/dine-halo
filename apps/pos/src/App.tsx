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
  ArrowRight,
  Clock3,
  Utensils,
  Armchair,
  LockKeyhole,
  ShoppingBag,
} from 'lucide-react'
import type { State } from '@dinehalo/contracts'
import { useStore, type Store } from './api.ts'
import { Feedback, Modal, money, time, useNav, labels, activeOrder, HoldSummary } from './ui.tsx'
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
export function App() {
  usePreferences()
  const [settings, openSettings] = useState(false)
  const api = useStore()
  const { state, offline, busy, uncertain } = api
  const { page, go, orderId } = useNav()
  const [manage, setManage] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!api.recovered) return
    const { command, receipt } = api.recovered
    setNotice(
      labels[command.kind] +
        '已确认' +
        (receipt.change === undefined ? '' : ' · 找零 ' + money(receipt.change)),
    )
    if (command.kind === 'pickup') go('pickup')
    else if ('orderId' in command || command.kind === 'seat' || command.kind === 'quick')
      go('floor', receipt.entityId)
  }, [api.recovered, go])
  if (!state)
    return (
      <div className="grid min-h-screen place-content-center">
        <h1>{translate('DineHalo · 松庭小馆')}</h1>
        {offline ? <Feedback api={api} /> : <p>{translate('正在连接门店主机…')}</p>}
      </div>
    )
  const day = state.days.find((d) => !d.closed)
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
        {sections.map(([p, label, Icon]) => (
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
        <button
          onClick={() => {
            api.clear()
            setManage(true)
          }}
        >
          <Utensils size={23} />
          {translate('菜单管理')}
        </button>
        <button
          onClick={() => {
            api.clear()
            openSettings(true)
          }}
        >
          <Settings size={23} />
          {translate('设置')}
        </button>
        <div className="mt-auto grid justify-items-center gap-1 pb-5 text-sm">
          <Monitor size={20} />
          {translate('演示终端')}
        </div>
      </nav>
      <main>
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
            <span className={offline ? 'warning' : 'online'}>
              {translate(offline ? '主机失联' : busy ? '提交中…' : '主机在线')}
            </span>
            <Clock zone={state.store.zone} />
            <span className="flex items-center gap-2">
              <UserRound size={18} />
              {translate('林 · 演示')}
            </span>
          </div>
        </header>
        <Feedback api={api} />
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
              <Check className="inline" /> {translate(notice)}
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
              <Order key={order.id} order={order} state={state} api={api} notify={setNotice} />
            ) : (
              <Floor key={day?.id} state={state} api={api} clear={() => setNotice('')} />
            )
          ) : (
            <Records state={state} api={api} page={page} />
          )}
        </fieldset>
      </main>
    </div>
  )
}

function Floor({ api, state, clear }: { api: Store; state: State; clear: () => void }) {
  const [table, setTable] = useState('')
  const go = useNav((s) => s.go)
  const day = state.days.find((d) => !d.closed)
  const live = state.orders.filter(activeOrder)
  const paid = state.orders.filter((o) => o.dayId === day?.id && o.payment)
  const seated = live.filter((o) => o.tableId)
  const free = state.tables.length - seated.length
  const today = new Set(state.orders.filter((o) => o.dayId === day?.id).map((o) => o.id))
  const tasks = new Set(state.tasks.filter((t) => today.has(t.orderId)).map((t) => t.id))
  const pending = tasks.size + state.tickets.filter((t) => tasks.has(t.taskId)).length
  function openDay() {
    clear()
    void api.submit({ kind: 'openDay' })
  }
  async function seat() {
    if (!day) return
    const result = await api.submit({ kind: 'seat', tableId: table, dayId: day.id })
    if (result) {
      setTable('')
      go('floor', result.entityId)
    }
  }
  return (
    <div className="split">
      <section className="workspace">
        <div className="row">
          <div className="flex items-center gap-4">
            <h1>{translate('堂食桌台')}</h1>
            <button
              className="primary"
              disabled={!state.capabilities?.quickOrders}
              aria-describedby={state.capabilities?.quickOrders ? undefined : 'quick-unavailable'}
              onClick={() => {
                clear()
                api.clear()
                if (day) go('quick')
                else setTable('快单')
              }}
            >
              <ShoppingBag size={20} />
              {translate('快单')}
            </button>
          </div>
          {day ? (
            <div className="flex gap-5 muted">
              <span className="dot">
                {translate('空闲')} {free}
              </span>
              <span className="dot active">
                {translate('用餐中')} {seated.length}
              </span>
            </div>
          ) : (
            <span className="floor-closed">
              <LockKeyhole size={17} />
              {translate('请先开启营业日')}
            </span>
          )}
        </div>
        {!state.capabilities?.quickOrders && (
          <p className="warning mt-3" id="quick-unavailable" role="status">
            {translate(
              '当前门店核心服务不支持快单。请更新并重启门店核心服务，再刷新收银终端。堂食仍可使用。',
            )}
          </p>
        )}
        <div className="area row">
          <span>
            {translate('大厅 ·')} {state.tables.length} {translate('桌')}
          </span>
          <small>{translate(day ? '选择桌台开桌或继续点餐' : '点击桌台查看如何开桌')}</small>
        </div>
        {state.capabilities?.quickOrders && day && live.length > seated.length && (
          <button className="secondary w-full mb-3" onClick={() => go('quick')}>
            {translate('未结快单')} {live.length - seated.length} {translate('单 · 按号续点')}{' '}
            <ArrowRight size={18} />
          </button>
        )}
        <div className="floor-grid">
          {state.tables.map((t) => {
            const current = live.find((o) => o.tableId === t.id)
            return (
              <button
                className={'table-tile ' + (!day ? 'locked' : current ? 'occupied' : '')}
                key={t.id}
                aria-haspopup={!day || !current ? 'dialog' : undefined}
                onClick={() => {
                  clear()
                  api.clear()
                  if (day && current) go('floor', current.id)
                  else setTable(t.id)
                }}
              >
                <span className="row w-full">
                  <span className="table-id">{t.id}</span>
                  <small className="flex items-center gap-1">
                    <Armchair size={17} />
                    {t.seats} {translate('位')}
                  </small>
                </span>
                {!day ? (
                  <span className="lock-label">
                    <LockKeyhole size={15} />
                    {translate('暂不可开桌')}
                  </span>
                ) : current ? (
                  <>
                    <b className="text-xl">{money(current.total)}</b>
                    <small>
                      {translate('预计总额 · 未送')} {current.unsentCount} {translate('份')}
                    </small>
                    <span>
                      {translate('应收')} {money(current.check?.due ?? 0)}
                    </span>
                    <HoldSummary order={current} />
                  </>
                ) : (
                  <span className="free">{translate('空闲')}</span>
                )}
              </button>
            )
          })}
        </div>
      </section>
      <aside>
        <div className="day-panel">
          <svg viewBox="0 0 330 135" preserveAspectRatio="none" aria-hidden>
            <circle cx="252" cy="47" r="23" fill="#f5d08b" />
            <path fill="#418e79" d="M0 102Q80 115 137 79T208 61Q240 72 276 56T330 45V135H0" />
            <path fill="#2a725e" d="M0 75Q74 74 130 96T273 80L330 66V135H0" />
            <path fill="#145c4e" d="M0 127Q84 118 126 110T267 99L330 87V135H0" />
            {[216, 237, 294, 308, 321].map((x, i) => (
              <path
                key={x}
                transform={'translate(' + x + ' ' + (100 - i * 2) + ') scale(' + (0.45 + i * 0.18) + ')'}
                fill="#0d5144"
                d="M0-52l-9 21h5l-10 18h9l-12 12h34L5-13h9L4-31h5Z"
              />
            ))}
          </svg>
          <div>
            <span>{translate('营业日')}</span>
            <h2>{translate(day ? dateText(day.date) : '尚未开日')}</h2>
          </div>
          {day ? (
            <button onClick={() => go('report')}>
              {translate('查看营业报表')}
              <ArrowRight size={18} />
            </button>
          ) : (
            <button onClick={openDay}>
              {translate('开启营业日')}
              <ArrowRight size={18} />
            </button>
          )}
        </div>
        <h2>{translate('本日概览')}</h2>
        <div className="metric">
          <small>{translate('现金净收 · USD')}</small>
          <h1>{money(paid.reduce((n, o) => n + o.payment!.paid, 0))}</h1>
        </div>
        <div className="row">
          <span>{translate('已结订单')}</span>
          <b>
            {paid.length} {translate('单')}
          </b>
        </div>
        <div className="row">
          <span>{translate('未结订单预计总额')}</span>
          <b>{money(live.reduce((n, o) => n + o.total, 0))}</b>
        </div>
        <div className="row">
          <span>{translate('未结订单应收')}</span>
          <b>{money(live.reduce((n, o) => n + (o.check?.due ?? 0), 0))}</b>
        </div>
        <button className="row link" onClick={() => go('kitchen')}>
          <span>
            <Utensils size={18} className="inline mr-2" />
            {translate('本日厨房待处理')}
          </span>
          <span>
            {pending} {translate('项')} <ArrowRight size={16} className="inline" />
          </span>
        </button>
        <small className="mt-auto break-all">
          {api.terminal} · {state.store.zone}
        </small>
      </aside>
      {table && !day && (
        <Modal title={translate(table + ' · 营业日尚未开启')} close={() => setTable('')} api={api}>
          <p className="py-5">
            {translate(
              table === '快单'
                ? '接快单需要先开启营业日。开启后，再点快单直接选菜。'
                : '开桌前需要先开启营业日。开启后，请再选择桌台开桌。',
            )}
          </p>
          <div className="flex gap-3">
            <button className="secondary flex-1" disabled={api.busy} onClick={() => setTable('')}>
              {translate('取消')}
            </button>
            <button
              className="primary flex-1"
              disabled={api.busy || !!api.uncertain || api.offline}
              onClick={openDay}
            >
              {translate('开启营业日')}
            </button>
          </div>
        </Modal>
      )}
      {table && day && (
        <Modal title={translate(table + ' · 大厅')} close={() => setTable('')} api={api}>
          <p className="py-5">{translate('确认开桌并开始堂食点餐？')}</p>
          <button
            className="primary w-full"
            disabled={api.busy || !!api.uncertain || api.offline}
            onClick={() => void seat()}
          >
            {translate('确认开桌')}
          </button>
        </Modal>
      )}
    </div>
  )
}
