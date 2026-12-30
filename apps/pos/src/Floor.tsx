import { mixedReceipt, signed, unresolved, local } from './payments.ts'
import { useState } from 'react'
import { ServiceActions } from './Service.tsx'
import { splitStatus } from './Split.tsx'
import {
  GroupDialog,
  GroupInfo,
  joinedLabel,
  Merge,
  pendingPayment,
  VacancyDialog,
  type Vacancy,
  waitingSessions,
} from './Groups.tsx'
import { Armchair, ArrowRight, LockKeyhole, ShoppingBag, UsersRound, Utensils } from 'lucide-react'
import { staffLabel } from './identity/staff.ts'
import type { State, DiningView, OrderView } from '@dinehalo/contracts'
import { t as translate } from './translate.ts'
import { dateText } from './preferences.ts'
import type { Store } from './api.ts'
import { Modal, money, time, useNav, activeOrder, HoldSummary, HoldTime, countText } from './ui.tsx'
import './floor.css'

const maxGuests = 2147483647
const views = ['金额', '时长', '票号', '服务员', '人数', '待办']
const statuses = ['全部', '空闲', '用餐中', '待清台']

function parseGuests(value: string) {
  const count = Number(value)
  return /^\d+$/.test(value) && count > 0 && count <= maxGuests ? count : 0
}

function GuestInput({
  label,
  value,
  setValue,
}: {
  label: string
  value: string
  setValue: (value: string) => void
}) {
  return (
    <div className="floor-count">
      <label>
        {translate(label)}
        <input
          aria-label={translate(label)}
          inputMode="numeric"
          required
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <div>
        {[1, 2, 3, 4, 5, 6, 8].map((n) => (
          <button
            type="button"
            key={n}
            aria-pressed={value === String(n)}
            onClick={() => setValue(String(n))}
          >
            {n}
          </button>
        ))}
      </div>
      {value && !parseGuests(value) && <span className="warning">{translate('请填写正整数')}</span>}
    </div>
  )
}

function GuestTotals({ session }: { session: DiningView }) {
  return (
    <span>
      {translate('在座')} {session.present ?? translate('待补')} · {translate('累计')}{' '}
      {session.guests ?? translate('待补')}
    </span>
  )
}

const actions = { add: '新增顾客', leave: '顾客离开', correct: '更正人数' }
export function GuestButton({
  session,
  api,
  onSaved,
}: {
  session: DiningView
  api: Store
  onSaved?: () => void
}) {
  const [original, setOriginal] = useState<DiningView>()
  const [action, setAction] = useState<keyof typeof actions>('add')
  const [value, setValue] = useState('')
  const day = api.state?.days.find((d) => !d.closed)
  const stale =
    original && (original.sessionId !== session.sessionId || original.version !== session.version)
  const count = parseGuests(value)
  const previous = original?.guests ?? 0
  const present = original?.present ?? 0
  const change = action === 'add' ? count : action === 'correct' ? count - previous : 0
  const after = present + change - (action === 'leave' ? count : 0)
  const valid = count > 0 && after >= 0 && previous + change <= maxGuests
  const blocked = api.busy || api.offline || !!api.uncertain || !!stale || !day
  async function submit() {
    if (!original || blocked || !valid || !day) return
    const result = await api.submit({
      kind: 'guests',
      dayId: day.id,
      sessionId: original.sessionId,
      version: original.version,
      action,
      count,
    })
    if (result) {
      setOriginal(undefined)
      onSaved?.()
    }
  }
  return (
    <>
      <button
        className="guest-trigger"
        aria-label={translate('调整人数')}
        title={translate('调整人数')}
        onClick={() => {
          api.clear()
          setOriginal(session)
          setValue('')
          setAction(session.guests === null ? 'correct' : 'add')
        }}
      >
        <UsersRound size={18} />
        {session.present ?? translate('待补')}
      </button>
      {original && (
        <Modal
          title={original.tableId + ' · ' + translate('调整人数')}
          api={api}
          close={() => setOriginal(undefined)}
        >
          <form
            className="floor-form"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <GuestTotals session={original} />
            <div className="guest-actions">
              {(['add', 'leave', 'correct'] as const).map((k) => (
                <button
                  type="button"
                  key={k}
                  aria-pressed={k === action}
                  disabled={original.guests === null && k !== 'correct'}
                  onClick={() => {
                    setValue('')
                    setAction(k)
                  }}
                >
                  {translate(actions[k])}
                </button>
              ))}
            </div>
            <GuestInput label="人数变更" value={value} setValue={setValue} />
            {action === 'correct' && <small>{translate('输入更正后的累计人数')}</small>}
            {stale ? (
              <p className="warning">{translate('桌台已变化，请重新核对')}</p>
            ) : valid ? (
              <strong>
                {translate('调整后')} · {translate('在座')} {after} · {translate('累计')}{' '}
                {previous + change}
              </strong>
            ) : (
              !!count && <p className="warning">{translate('请核对人数')}</p>
            )}
            <button className="primary" disabled={blocked || !valid}>
              {translate('确认调整')}
            </button>
          </form>
        </Modal>
      )}
    </>
  )
}

export function ClearDialog({
  api,
  sessions: initial,
  close,
  batch = false,
}: {
  api: Store
  sessions: DiningView[]
  close: () => void
  batch?: boolean
}) {
  const go = useNav((s) => s.go)
  // Keep the reviewed versions even if a background refresh replaces the parent list.
  const state = api.state!
  const [sessions] = useState(initial)
  const [chosen, setChosen] = useState<DiningView[]>(() => (batch ? [] : sessions))
  const day = api.state?.days.find((d) => !d.closed)
  const single = batch ? undefined : sessions[0]
  const changed = sessions.filter(
    (s) =>
      !api.state?.dining?.sessions.some(
        (current) =>
          current.sessionId === s.sessionId &&
          current.tableId === s.tableId &&
          current.settledAt &&
          current.version === s.version,
      ),
  )
  const blocked = !day || api.busy || api.offline || !!api.uncertain || pendingPayment(api, chosen)
  const splitPayment =
    single &&
    api.state?.settlements?.find((s) =>
      s.bills.some((b) =>
        b.lines.some((l) =>
          api.state?.orders.some((o) => o.id === l.orderId && o.sessionId === single.sessionId),
        ),
      ),
    )
  const payment =
    splitPayment && (!single?.lastPayment || splitPayment.at > single.lastPayment.at)
      ? splitPayment
      : single?.lastPayment
  async function confirm() {
    if (blocked || !day || !chosen.length || chosen.some((s) => changed.includes(s))) return
    const result = await api.submit({
      kind: 'clearTables',
      dayId: day.id,
      targets: chosen.map(({ sessionId, version }) => ({ sessionId, version })),
    })
    if (result) close()
  }
  async function resume() {
    if (blocked || !day || !single || changed.length) return
    const result = await api.submit({
      kind: 'continueDining',
      dayId: day.id,
      sessionId: single.sessionId,
      version: single.version,
    })
    if (result) {
      close()
      go('floor', result.entityId)
    }
  }
  return (
    <Modal
      title={single ? single.tableId + ' · ' + translate('待清台') : translate('批量清台')}
      api={api}
      close={close}
    >
      <div className="floor-form">
        {single ? (
          <div className="clear-summary">
            <div className="row">
              <GuestTotals session={single} />
              {!changed.length && <GuestButton session={single} api={api} onSaved={close} />}
              <strong>{money(single.paid)}</strong>
            </div>
            {single.settledAt && (
              <div>
                {translate('已结清')} · {time(single.settledAt, day?.zone ?? 'UTC')} ·{' '}
                <HoldTime since={single.settledAt} />
              </div>
            )}
            {payment && mixedReceipt(state, payment.id) && (
              <p>
                {translate('混合收款')} · {payment.id}
              </p>
            )}
            {payment && !mixedReceipt(state, payment.id) && (
              <>
                <h3>
                  {translate('最后一笔付款')} · {money(payment.paid)}
                </h3>
                <small>
                  {time(payment.at, day?.zone ?? 'UTC')} · {translate('收到现金')}{' '}
                  {money(payment.tendered)} · {translate('找零')} {money(payment.change)}
                </small>
                <small className="break-all">{payment.id}</small>
              </>
            )}
          </div>
        ) : (
          <div className="clear-list">
            {sessions.map((s) => (
              <label key={s.sessionId}>
                <input
                  type="checkbox"
                  aria-label={s.groupId ? joinedLabel() + ' ' + s.sourceTableId : s.tableId}
                  checked={chosen.includes(s)}
                  disabled={changed.includes(s) && !chosen.includes(s)}
                  onChange={(e) => {
                    const members = sessions.filter((n) =>
                      s.groupId ? n.groupId === s.groupId : n === s,
                    )
                    setChosen(
                      e.target.checked
                        ? [...chosen, ...members]
                        : chosen.filter((c) => !members.includes(c)),
                    )
                  }}
                />
                <b>
                  {s.tableId}
                  {s.groupId && ' · ' + joinedLabel() + ' ' + s.sourceTableId}
                </b>
                <GuestTotals session={s} />
                {s.settledAt && (
                  <span>
                    {time(s.settledAt, day?.zone ?? 'UTC', false)} · <HoldTime since={s.settledAt} />
                  </span>
                )}
                <strong>{money(s.paid)}</strong>
              </label>
            ))}
          </div>
        )}
        {changed.length > 0 && (
          <p className="warning">
            {changed.map((s) => s.tableId).join(' / ')} · {translate('桌台已变化，请重新核对')}
          </p>
        )}
        <p>
          {translate(
            pendingPayment(api, chosen)
              ? '请到营业报表核对收款'
              : '请确认顾客已离开，清台后不能继续原单',
          )}
        </p>
        <div className="flex gap-3">
          {single ? (
            <button
              className="secondary flex-1"
              disabled={blocked || !!changed.length}
              onClick={() => void resume()}
            >
              {translate('继续加菜')}
            </button>
          ) : (
            <button className="secondary flex-1" disabled={api.busy} onClick={close}>
              {translate('取消')}
            </button>
          )}
          <button
            className="primary flex-1"
            disabled={blocked || !chosen.length || chosen.some((s) => changed.includes(s))}
            onClick={() => void confirm()}
          >
            {translate('确认清台')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function TableInfo({
  state,
  view,
  order,
  session,
  active,
}: {
  state: State
  active: OrderView[]
  view: string
  order: OrderView | undefined
  session: DiningView | undefined
}) {
  const attempts =
    state.m7?.ops.filter(
      (op) => op.orderIds.some((id) => active.some((o) => o.id === id)) && unresolved(op),
    ) ?? []
  if (session?.settledAt)
    return (
      <>
        <strong>
          {translate('已结清')} · {translate('待清台')}
        </strong>
        <b className="text-xl">{money(session.paid)}</b>
        <small>
          <HoldTime since={session.settledAt} />
          {view === '人数' && <GuestTotals session={session} />}
          {view === '服务员' && <span> · {staffLabel(state, session.server)}</span>}
          {view === '票号' && <span> · {session.ticket}</span>}
        </small>
      </>
    )
  if (!order)
    return session ? (
      <span className="warning">{translate('核对桌台')}</span>
    ) : (
      <span className="free">{translate('空闲')}</span>
    )
  const pending = active.flatMap((o) => o.portions.filter((p) => p.status === 'unsent'))
  const ready = pending.filter((p) => !p.heldAt).length
  return (
    <>
      {view === '金额' || !session ? (
        <>
          <b className="text-xl">
            {money((session?.paid ?? 0) + active.reduce((sum, o) => sum + o.total, 0))}
          </b>
          {!!session?.paid && (
            <small>
              {translate('已结')} {money(session.paid)}
            </small>
          )}
          <small>
            {translate('预计总额 · 普通未送')} {countText(ready, '份')}
          </small>
          {pending.length > 0 && (
            <small>
              {translate('未送预估（含暂缓）')} {money(pending.reduce((sum, p) => sum + p.total, 0))}
            </small>
          )}
          <span>
            {attempts.length > 0 && (
              <strong className="warning">
                {local('待查', 'Pending')} {attempts.length} ·{' '}
              </strong>
            )}
            {translate('应收')} {money(active.reduce((sum, o) => sum + (o.check?.due ?? 0), 0))}
          </span>
        </>
      ) : (
        <>
          <small>{translate(view)}</small>
          <strong className="floor-indicator">
            {view === '时长' ? (
              <HoldTime since={session.started} />
            ) : view === '票号' ? (
              session.ticket
            ) : view === '服务员' ? (
              staffLabel(state, session.server)
            ) : view === '人数' ? (
              <GuestTotals session={session} />
            ) : (
              <>
                {translate('待送')} {countText(ready, '份')}
              </>
            )}
          </strong>
        </>
      )}
      {session && view !== '人数' && (
        <small>
          <GuestTotals session={session} />
        </small>
      )}
      {active.map((o) => (
        <HoldSummary key={o.id} order={o} />
      ))}
    </>
  )
}

export function Floor({ api, state, clear }: { api: Store; state: State; clear: () => void }) {
  const [table, setTable] = useState('')
  const [view, setView] = useState('金额')
  const [filter, setFilter] = useState('全部')
  const [guests, setGuests] = useState('')
  const [preview, setPreview] = useState<{ sessions: DiningView[]; batch: boolean }>()
  const go = useNav((s) => s.go)
  const day = state.days.find((d) => !d.closed)
  const live = state.orders.filter(activeOrder)
  const paid = state.orders.filter((o) => o.dayId === day?.id && o.payment)
  const sessions = state.dining?.sessions ?? []
  const waiting = waitingSessions(state)
  const [merging, setMerging] = useState(false)
  const [group, setGroup] = useState<NonNullable<State['groups']>[number]>()
  const [vacancy, setVacancy] = useState<Vacancy>()
  const tables = state.tables.map((t) => {
    const session = sessions.find((s) => s.tableId === t.id)
    const current = live.find((o) => (session ? o.id === session.orderId : o.tableId === t.id))
    const joined = state.groups?.find((g) => g.id === session?.groupId)
    const vacant = state.vacancies?.find((v) => v.tableId === t.id)
    const status =
      vacant || (joined ? joined.settledAt : session?.settledAt)
        ? '待清台'
        : current || session
          ? '用餐中'
          : '空闲'
    return { t, session, current, status, joined, vacant }
  })
  const pendingClear = tables.filter((t) => t.status === '待清台').length
  const shown = tables.filter((row) => filter === '全部' || row.status === filter)
  const free = tables.filter((row) => row.status === '空闲').length
  const server = api.station?.session.role === 'server'
  const reports = !api.station || api.station.manager
  const quick = live.filter((o) => !o.tableId).length
  const today = new Set(state.orders.filter((o) => o.dayId === day?.id).map((o) => o.id))
  const tasks = new Set(state.tasks.filter((t) => today.has(t.orderId)).map((t) => t.id))
  const pending = tasks.size + state.tickets.filter((t) => tasks.has(t.taskId)).length
  function openDay() {
    clear()
    void api.submit({ kind: 'openDay' })
  }
  async function seat() {
    if (!day || (state.dining && !parseGuests(guests))) return
    const result = await api.submit({
      kind: 'seat',
      tableId: table,
      dayId: day.id,
      ...(state.dining ? { guests: parseGuests(guests) } : {}),
    })
    if (result) {
      setTable('')
      go('floor', result.entityId)
    }
  }
  return (
    <div className="split">
      <section className="workspace">
        <div className="row floor-heading">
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
            <div className="flex flex-wrap gap-3 muted">
              <span className="dot">
                {translate('空闲')} {free}
              </span>
              <span className="dot active">
                {translate('用餐中')} {tables.length - free - pendingClear}
              </span>
              {state.dining && (
                <span className="dot settled">
                  {translate('待清台')} {pendingClear}
                </span>
              )}
            </div>
          ) : (
            <span className="floor-closed">
              <LockKeyhole size={17} />
              {translate('请先开启营业日')}
            </span>
          )}
        </div>
        {!server && !state.capabilities?.quickOrders && (
          <p className="warning mt-3" id="quick-unavailable" role="status">
            {translate(
              '当前门店核心服务不支持快单。请更新并重启门店核心服务，再刷新收银终端。堂食仍可使用。',
            )}
          </p>
        )}
        <div className="area row floor-controls">
          <span>
            {translate('大厅 ·')} {state.tables.length} {translate('桌')}
          </span>
          {day && state.dining ? (
            <div className="floor-switch">
              {state.service && <ServiceActions api={api} />}
              {state.groups && (
                <button
                  className="secondary"
                  disabled={sessions.filter((s) => !s.groupId).length < 2}
                  onClick={() => {
                    api.clear()
                    clear()
                    setMerging(true)
                  }}
                >
                  {translate('合桌')}
                </button>
              )}
              <select
                aria-label={translate('桌图视图')}
                value={view}
                onChange={(e) => setView(e.target.value)}
              >
                {views.map((v) => (
                  <option key={v} value={v}>
                    {translate(v)}
                  </option>
                ))}
              </select>
              <select
                aria-label={translate('桌台状态')}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                {statuses.map((v) => (
                  <option key={v} value={v}>
                    {translate(v)}
                  </option>
                ))}
              </select>
              <button
                className="secondary"
                disabled={!waiting.length}
                onClick={() => {
                  clear()
                  api.clear()
                  setPreview({ sessions: waiting, batch: true })
                }}
              >
                {translate('批量清台')}
              </button>
            </div>
          ) : (
            <small>{translate(day ? '选择桌台开桌或继续点餐' : '点击桌台查看如何开桌')}</small>
          )}
        </div>
        {state.capabilities?.quickOrders && day && quick > 0 && (
          <button className="secondary w-full mb-3" onClick={() => go('quick')}>
            {translate('未结快单')} {quick} {translate('单 · 按号续点')} <ArrowRight size={18} />
          </button>
        )}
        {!shown.length && <p className="muted">{translate('暂无符合条件的桌台')}</p>}
        <div className="floor-grid">
          {shown.map(({ t, current, session, joined, vacant, status }) => {
            const active = live.filter((o) =>
              session
                ? joined
                  ? joined.sessionIds.includes(o.sessionId)
                  : o.sessionId === session.sessionId
                : o === current,
            )
            const plans = state.splits?.filter((p) => active.some((o) => p.orderIds.includes(o.id)))
            const plan =
              plans?.find((p) => !p.confirmed) ?? plans?.find((p) => p.orderIds.length > 1) ?? plans?.[0]
            return (
              <button
                className={
                  'table-tile ' +
                  (!day
                    ? 'locked'
                    : status === '待清台'
                      ? 'settled'
                      : current || joined
                        ? 'occupied'
                        : '')
                }
                key={t.id}
                disabled={(!day && server) || (!!session && !session.settledAt && !current && !joined)}
                aria-haspopup={!day || !current || joined ? 'dialog' : undefined}
                onClick={() => {
                  clear()
                  api.clear()
                  if (day && vacant) setVacancy(vacant)
                  else if (day && joined) setGroup(joined)
                  else if (day && session?.settledAt) setPreview({ sessions: [session], batch: false })
                  else if (day && current) go('floor', current.id)
                  else {
                    setGuests('')
                    setTable(t.id)
                  }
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
                ) : vacant ? (
                  <>
                    <b>{translate('待清台')}</b>
                    <span>
                      {translate('已腾桌')} · <HoldTime since={vacant.at} />
                    </span>
                  </>
                ) : joined ? (
                  <GroupInfo group={joined} state={state} view={view} />
                ) : (
                  <TableInfo
                    state={state}
                    view={view}
                    order={current}
                    session={session}
                    active={active}
                  />
                )}
                {plan && (
                  <small className={plan.confirmed ? '' : 'warning'}>
                    {translate(splitStatus(plan))}
                  </small>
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
            reports && (
              <button onClick={() => go('report')}>
                {translate('查看营业报表')}
                <ArrowRight size={18} />
              </button>
            )
          ) : (
            <button disabled={server} onClick={openDay}>
              {translate('开启营业日')}
              <ArrowRight size={18} />
            </button>
          )}
        </div>
        {reports && (
          <>
            <h2>{translate('本日概览')}</h2>
            <div className="metric">
              <small>{translate(state.m7 ? '净收 · USD' : '现金净收 · USD')}</small>
              <h1>
                {signed(
                  state.m7?.totals.net ??
                    paid.reduce((n, o) => n + o.payment!.paid, 0) +
                      (state.settlements
                        ?.filter((s) => s.dayId === day?.id)
                        .reduce((sum, s) => sum + s.paid, 0) ?? 0),
                )}
              </h1>
            </div>
            <div className="row">
              <span>{translate('已结订单')}</span>
              <b>
                {countText(
                  state.orders.filter((o) => o.dayId === day?.id && o.status === 'paid').length,
                  '单',
                )}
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
          </>
        )}
        <button className="row link" onClick={() => go('kitchen')}>
          <span>
            <Utensils size={18} className="inline mr-2" />
            {translate('本日厨房待处理')}
          </span>
          <span>
            {countText(pending, '项')} <ArrowRight size={16} className="inline" />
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
          <form
            className="floor-form"
            onSubmit={(e) => {
              e.preventDefault()
              void seat()
            }}
          >
            {state.dining ? (
              <GuestInput label="用餐人数" value={guests} setValue={setGuests} />
            ) : (
              <p>{translate('确认开桌并开始堂食点餐？')}</p>
            )}
            <div className="flex gap-3">
              <button
                className="secondary flex-1"
                type="button"
                disabled={api.busy}
                onClick={() => setTable('')}
              >
                {translate('取消')}
              </button>
              <button
                className="primary flex-1"
                disabled={
                  api.busy || !!api.uncertain || api.offline || (!!state.dining && !parseGuests(guests))
                }
              >
                {translate('确认开桌')}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {preview && <ClearDialog api={api} {...preview} close={() => setPreview(undefined)} />}
      {merging && <Merge api={api} close={() => setMerging(false)} />}
      {group && <GroupDialog api={api} group={group} close={() => setGroup(undefined)} />}
      {vacancy && <VacancyDialog api={api} item={vacancy} close={() => setVacancy(undefined)} />}
    </div>
  )
}
