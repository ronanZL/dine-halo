import { useEffect, useState } from 'react'
import {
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
} from 'lucide-react'
import type { State } from '@dinehalo/contracts'
import { useStore, type Store } from './api.ts'
import { Feedback, Modal, money, time, useNav, labels, activeOrder, HoldSummary } from './ui.tsx'
import { Order } from './Order.tsx'
import { Records } from './Records.tsx'
const sections = [
  ['floor', '堂食', LayoutGrid],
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
  const api = useStore()
  const { state, offline, busy, uncertain } = api
  const { page, go, orderId } = useNav()
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!api.recovered) return
    const { command, receipt } = api.recovered
    setNotice(
      labels[command.kind] +
        '已确认' +
        (receipt.change === undefined ? '' : ' · 找零 ' + money(receipt.change)),
    )
    if ('orderId' in command || command.kind === 'seat') go('floor', receipt.entityId)
  }, [api.recovered, go])
  if (!state)
    return (
      <div className="grid min-h-screen place-content-center">
        <h1>DineHalo · 松庭小馆</h1>
        {offline ? <Feedback api={api} /> : <p>正在连接门店主机…</p>}
      </div>
    )
  const day = state.days.find((d) => !d.closed)
  const order = state.orders.find((o) => o.id === orderId && activeOrder(o))
  function navigate(target: typeof page) {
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
          <button key={p} aria-current={p === page ? 'page' : undefined} onClick={() => navigate(p)}>
            <Icon size={24} />
            {label}
          </button>
        ))}
        <div className="mt-auto grid justify-items-center gap-1 pb-5 text-sm">
          <Monitor size={20} />
          演示终端
        </div>
      </nav>
      <main>
        <header className="row">
          <div className="flex items-center gap-4">
            <h2>{state.store.zh}</h2>
            <span className="muted">{state.store.en}</span>
            <span className={day ? 'badge' : 'badge neutral'}>
              {day ? '营业中 · ' + day.date : '未营业'}
            </span>
          </div>
          <div className="flex items-center gap-5">
            <span className={offline ? 'warning' : 'online'}>
              {offline ? '主机失联' : busy ? '提交中…' : '主机在线'}
            </span>
            <Clock zone={state.store.zone} />
            <span className="flex items-center gap-2">
              <UserRound size={18} />林 · 演示
            </span>
          </div>
        </header>
        <Feedback api={api} />
        {notice && (
          <div role="status" className="notice row">
            <span>
              <Check className="inline" /> {notice}
            </span>
            <button onClick={() => setNotice('')}>完成</button>
          </div>
        )}
        <fieldset
          key={api.recovered?.command.commandId}
          className="stage"
          disabled={busy || offline || !!uncertain}
        >
          {page === 'floor' ? (
            order ? (
              <Order key={order.id} order={order} state={state} api={api} notify={setNotice} />
            ) : (
              <Floor state={state} api={api} clear={() => setNotice('')} />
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
  const free = state.tables.length - live.length
  const today = new Set(state.orders.filter((o) => o.dayId === day?.id).map((o) => o.id))
  const tasks = new Set(state.tasks.filter((t) => today.has(t.orderId)).map((t) => t.id))
  const pending = tasks.size + state.tickets.filter((t) => tasks.has(t.taskId)).length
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
          <h1>堂食桌台</h1>
          <div className="flex gap-5 muted">
            <span className="dot">空闲 {free}</span>
            <span className="dot active">用餐中 {live.length}</span>
          </div>
        </div>
        <div className="area row">
          <span>大厅 · {state.tables.length} 桌</span>
          <small>{day ? '选择桌台开桌或继续点餐' : '开启营业日后可开桌'}</small>
        </div>
        <div className="floor-grid">
          {state.tables.map((t) => {
            const current = live.find((o) => o.tableId === t.id)
            return (
              <button
                className={'table-tile ' + (current ? 'occupied' : '')}
                key={t.id}
                disabled={!day}
                onClick={() => {
                  clear()
                  api.clear()
                  if (current) go('floor', current.id)
                  else setTable(t.id)
                }}
              >
                <span className="row w-full">
                  <span className="table-id">{t.id}</span>
                  <small className="flex items-center gap-1">
                    <Armchair size={17} />
                    {t.seats} 位
                  </small>
                </span>
                {current ? (
                  <>
                    <b className="text-xl">{money(current.total)}</b>
                    <small>预计总额 · 未送 {current.unsentCount} 份</small>
                    <span>应收 {money(current.check?.due ?? 0)}</span>
                    <HoldSummary order={current} />
                  </>
                ) : (
                  <span className="free">空闲</span>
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
            <span>营业日</span>
            <h2>{day ? day.date : '尚未开日'}</h2>
          </div>
          {day ? (
            <button onClick={() => go('report')}>
              查看营业报表
              <ArrowRight size={18} />
            </button>
          ) : (
            <button
              onClick={() => {
                clear()
                void api.submit({ kind: 'openDay' })
              }}
            >
              开启营业日
              <ArrowRight size={18} />
            </button>
          )}
        </div>
        <h2>本日概览</h2>
        <div className="metric">
          <small>现金净收 · USD</small>
          <h1>{money(paid.reduce((n, o) => n + o.payment!.paid, 0))}</h1>
        </div>
        <div className="row">
          <span>已结订单</span>
          <b>{paid.length} 单</b>
        </div>
        <div className="row">
          <span>未结订单预计总额</span>
          <b>{money(live.reduce((n, o) => n + o.total, 0))}</b>
        </div>
        <div className="row">
          <span>未结订单应收</span>
          <b>{money(live.reduce((n, o) => n + (o.check?.due ?? 0), 0))}</b>
        </div>
        <button className="row link" onClick={() => go('kitchen')}>
          <span>
            <Utensils size={18} className="inline mr-2" />
            本日厨房待处理
          </span>
          <span>
            {pending} 项 <ArrowRight size={16} className="inline" />
          </span>
        </button>
        <small className="mt-auto break-all">
          {api.terminal} · {state.store.zone}
        </small>
      </aside>
      {table && day && (
        <Modal title={table + ' · 大厅'} close={() => setTable('')} api={api}>
          <p className="py-5">确认开桌并开始堂食点餐？</p>
          <button
            className="primary w-full"
            disabled={api.busy || !!api.uncertain || api.offline}
            onClick={() => void seat()}
          >
            确认开桌
          </button>
        </Modal>
      )}
    </div>
  )
}
