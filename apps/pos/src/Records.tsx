import { Operation, PaymentSummary } from './Payments.tsx'
import { mixedReceipt, signed } from './payments.ts'
import { Closing, BatchReport, ExternalPayment } from './Closing.tsx'
import { t as translate } from './translate.ts'
import { useState } from 'react'
import { Search } from 'lucide-react'
import {
  messages,
  type State,
  type KitchenTicket,
  type Task,
  type ErrorCode,
  type OrderView,
  type KitchenProgressOrder,
} from '@dinehalo/contracts'
import { ClearDialog } from './Floor.tsx'
import { PaymentTrail, forOrder, PaidNotes } from './Collections.tsx'
import { VacancyDialog, waitingSessions, type Vacancy } from './Groups.tsx'
import { CreditPreview } from './Service.tsx'
import type { DiningView } from '@dinehalo/contracts'
import type { Store } from './api.ts'
import { orderLabel, useNav, labels, time, money, activeOrder, type Page } from './ui.tsx'
import { ContactButton, usePhoneSearch } from './Contact.tsx'
import { displayDue } from './Reservation.tsx'
import { primaryName, dateText, dishName, stamp } from './preferences.ts'
import { Lines } from './Order.tsx'
import { seatLabel } from './PortionEditor.tsx'
import './history.css'
function unfinished(order: OrderView) {
  if (order.status === 'cancelled') return false
  if (order.collection) return !order.collection.collected
  return order.status === 'draft' || order.status === 'sent'
}
function sourceLine(order: OrderView) {
  if (order.tableId) return translate('堂食')
  if (order.mode === 'eatIn') return translate('店内用餐')
  const collection = order.collection
  if (!collection) return ''
  return [
    translate(collection.source === 'phone' ? '电话' : '柜台'),
    collection.name || translate('现场打包'),
    collection.tail ? '(***) ***-' + collection.tail : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
function whenLine(order: OrderView, zone: string, progress?: KitchenProgressOrder) {
  if (order.collection?.due) return translate('预计') + ' ' + displayDue(order.collection)
  const sent = order.collection?.queued ?? progress?.queued
  if (sent) return translate('送厨') + ' ' + stamp(sent, zone)
  return translate('下单') + ' ' + stamp(order.created, zone)
}
function prepLabel(order: OrderView, progress?: KitchenProgressOrder) {
  if (order.status === 'cancelled') return '已撤销'
  if (order.collection?.collected) return '已取餐'
  if (order.collection?.ready) return '已备好'
  if (progress) {
    const items = progress.items.filter((item) => item.active)
    if (progress.items.some((item) => item.notice) || progress.tickets.length) return '改退'
    if (items.some((item) => item.progress === 'unknown')) return '待核实纸票'
    if (
      items.length &&
      items.every((item) => item.progress === 'completed' || item.progress === 'stopped')
    )
      return '已完成'
    if (items.some((item) => item.progress === 'started')) return '制作中'
    return '待制作'
  }
  if (!order.check) return '点餐中'
  return '已送厨'
}
function matchesOrder(order: OrderView, term: string, phoneIds?: string[]) {
  if (!term) return true
  if (phoneIds) return phoneIds.includes(order.id)
  const text = term.toLowerCase().replace(/^#/, '')
  const pickup = String(order.pickup ?? '')
  const tail = term.replace(/\D/g, '')
  return !!(
    order.tableId?.toLowerCase().includes(text) ||
    pickup === text ||
    pickup.padStart(3, '0') === text ||
    order.collection?.name?.toLowerCase().includes(text) ||
    (tail && order.collection?.tail === tail.slice(-4)) ||
    order.payment?.id.includes(term) ||
    order.id.includes(term)
  )
}
function ticketText(ticket: KitchenTicket) {
  const after = ticket.after
  if (!after)
    return [translate('撤销票'), ticket.before.choices.map(primaryName).join(' / ')]
      .filter(Boolean)
      .join(' · ')
  return (
    translate('改菜票 · ') +
    ticket.before.choices
      .map((c, i) =>
        c.id === after.choices[i]?.id
          ? null
          : (c.group.startsWith('method') ? translate('主菜 ') + c.group.slice(-1) + ' · ' : '') +
            primaryName(c) +
            ' → ' +
            (after.choices[i] ? primaryName(after.choices[i]) : '—'),
      )
      .filter(Boolean)
      .join(' · ')
  )
}
function Trail({
  task,
  tickets,
  zone,
  service,
}: {
  service: string
  task: Task
  tickets: KitchenTicket[]
  zone: string
}) {
  return (
    <div className="review mt-3">
      <b>
        {task.tableId} {translate('原制作任务 · 第')} {task.batchNo} {translate('批 ·')}{' '}
        {translate(service || seatLabel(task.seatNo))} · {dishName(task.snapshot)}{' '}
        {task.snapshot.choices.map(primaryName).join(' / ')}
      </b>
      <small className="block">
        {translate('份号')} {task.portionId} {translate('· 任务')} {task.id}
      </small>
      {tickets.map((t) => (
        <div key={t.commandId} className="ticket-note">
          <b className={t.after ? 'online' : 'warning'}>{ticketText(t)}</b> · {t.tableId}{' '}
          {translate(service || seatLabel(t.seatNo))} · {time(t.created, zone)}
          <p>
            {money(t.before.total)} → {money(t.after?.total ?? 0)} · {t.reason}
            {translate(t.approvedBy ? ' · 批准人 ' + t.approvedBy : '')}
          </p>
          {t.kind === 'void' && (
            <p>
              {translate(
                t.restock
                  ? '返还 ' +
                      t.restock.quantity +
                      ' 份 · ' +
                      t.restock.reason +
                      ' · 批准人 ' +
                      t.restock.approvedBy
                  : '未返还库存',
              )}
            </p>
          )}
          <small>
            {translate('命令')} {t.commandId}
          </small>
        </div>
      ))}
    </div>
  )
}
export function Records({
  settlement,
  state,
  api,
  page,
}: {
  state: State
  api: Store
  settlement?: boolean
  page: Extract<Page, 'history' | 'report' | 'audit'>
}) {
  const go = useNav((s) => s.go)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'open' | 'done' | 'all'>('open')
  const [dayChoice, filterDay] = useState<string | null>(null)
  const phone = usePhoneSearch(query, api)
  const [closing, setClosing] = useState('')
  const context = (id?: string | null) => state.days.find((d) => d.id === id)
  const zone = (id?: string | null) => context(id)?.zone ?? state.store.zone
  const clock = (at: string, id?: string | null) =>
    time(at, zone(id)) + (context(id)?.estimated ? ' ≈ ' : ' ') + zone(id)
  const active = state.days.find((d) => !d.closed)
  const date = (id: string | null) => dateText(state.days.find((d) => d.id === id)?.date ?? '—')
  const carry = state.orders.filter(
    (o) => o.dayId === active?.id && o.payment && o.collection?.queued && !o.collection.collected,
  )
  const sales = state.orders.filter((o) => o.dayId === active?.id && o.payment)
  const open = state.orders.filter(activeOrder)
  const waiting = waitingSessions(state)
  const [vacancy, setVacancy] = useState<Vacancy>()
  const [preview, setPreview] = useState<DiningView[]>([])
  const clearAction = (
    <>
      {state.vacancies?.map((v) => (
        <button
          key={v.id}
          className="secondary"
          onClick={() => {
            setClosing('')
            setVacancy(v)
          }}
        >
          {v.tableId} · {translate('腾桌清台')}
        </button>
      ))}
      {waiting.length > 0 && (
        <div className="row">
          <span>
            {translate('待清台')} · {[...new Set(waiting.map((s) => s.tableId))].join(' / ')}
          </span>
          <button
            className="secondary"
            onClick={() => {
              setClosing('')
              setPreview(waiting)
            }}
          >
            {translate('批量清台')}
          </button>
        </div>
      )}
    </>
  )
  const byTask = Map.groupBy(state.tickets, (t) => t.taskId)
  function service(task: Task) {
    const o = state.orders.find((o) => o.id === task.orderId)
    return o?.mode ? orderLabel(o) : ''
  }
  const [view, switchView] = useState('订单')
  const [serial, filterSerial] = useState('')
  const lookup = (view === '订单' ? query : serial).trim()
  const receipts = state.settlements?.filter((r) => r.id.includes(lookup)) ?? []
  const defaultDay = state.days.find((d) => !d.closed)?.id ?? state.days[0]?.id ?? ''
  const dayFilter = dayChoice ?? defaultDay
  const term = query.trim()
  const results = state.orders
    .filter(
      (o) =>
        !lookup ||
        o.payment?.id.includes(lookup) ||
        forOrder(state, o).some((s) => s.id.includes(lookup)) ||
        (view === '订单' && matchesOrder(o, term, phone?.ids)),
    )
    .filter((o) => view !== '订单' || !dayFilter || dayFilter === o.dayId)
    .filter((o) => view !== '订单' || !!term || scope === 'all' || (scope === 'open') === unfinished(o))
    .sort((a, b) => {
      if (view !== '订单') return 0
      const open = Number(unfinished(b)) - Number(unfinished(a))
      if (open) return open
      if (unfinished(a))
        return (
          (a.collection?.due ?? a.collection?.queued ?? a.created).localeCompare(
            b.collection?.due ?? b.collection?.queued ?? b.created,
          ) || (a.pickup ?? 0) - (b.pickup ?? 0)
        )
      return b.created.localeCompare(a.created)
    })
  const trail = (task: Task) => (
    <Trail
      service={service(task)}
      key={task.id}
      task={task}
      tickets={byTask.get(task.id) ?? []}
      zone={zone(state.orders.find((o) => o.id === task.orderId)?.dayId)}
    />
  )
  const headings = { history: '订单', audit: '业务审计', report: '营业报表' }
  return (
    <section className="workspace h-full">
      <div className="row mb-5">
        <h1>{translate(page === 'history' ? view : headings[page])}</h1>
        <small>
          {page === 'history' && view === '订单' ? translate('未完成优先') + ' · ' : ''}
          {translate(state.store.zone)}
        </small>
      </div>
      {page === 'history' && state.settlements && (
        <>
          <div className="billing-tools mb-3">
            {['订单', '账单历史', '收款记录'].map((v) => (
              <button
                className={view === v ? 'primary' : 'secondary'}
                key={v}
                onClick={() => switchView(v)}
              >
                {translate(v)}
              </button>
            ))}
            {view !== '订单' && (
              <input
                className="finder"
                aria-label={translate('按流水查找')}
                placeholder={translate('按流水查找')}
                value={serial}
                onChange={(e) => filterSerial(e.target.value)}
              />
            )}
          </div>
          {(view !== '订单' || lookup) &&
            state.m7?.ops
              .filter(
                (o) =>
                  !o.legacy &&
                  [o.id, o.paymentId, o.settlementId, ...o.shares.map((s) => s.billId)].some((id) =>
                    id?.includes(lookup),
                  ),
              )
              .map((op) => <Operation key={op.id} op={op} state={state} />)}
          {(view !== '订单' || lookup) &&
            receipts.map((r) =>
              view === '账单历史' ? (
                r.bills.map((b) => <PaymentTrail key={b.id} state={state} receipt={r} billId={b.id} />)
              ) : (
                <PaymentTrail key={r.id} receipt={r} state={state} />
              ),
            )}
          {view !== '订单' &&
            results
              .filter((o) => o.payment && !mixedReceipt(state, o.payment.id))
              .map((o) => (
                <article className="review break-all" key={o.id}>
                  <b>
                    {translate('收款流水')} {o.payment!.id}
                  </b>
                  <p>
                    {o.payment!.tableId} · {o.payment!.collectedBy} · {o.payment!.at} · {o.dayId}
                  </p>
                  <small>
                    {translate('账单')} {o.check?.id} ·{' '}
                    {
                      state.audit.find(
                        (a) => a.kind === 'cash' && a.outcome === 'success' && a.entityId === o.id,
                      )?.terminal
                    }
                  </small>
                  <p>
                    {o.payment!.external ? (
                      <ExternalPayment value={o.payment!.external} />
                    ) : (
                      <>
                        {translate('交入现金')} {money(o.payment!.tendered)} · {translate('找零')}{' '}
                        {money(o.payment!.change)} · {translate('净收')} {money(o.payment!.paid)}
                      </>
                    )}
                  </p>
                  <Lines order={o} />
                </article>
              ))}
        </>
      )}
      {page === 'history' && view === '订单' && (
        <>
          <div className="order-history-filters">
            <label>
              <Search size={18} />
              <input
                type="search"
                aria-label={translate('查找订单')}
                placeholder={translate('取餐号、桌号、姓名或尾号')}
                autoComplete="off"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select
              aria-label={translate('订单范围')}
              value={scope}
              onChange={(e) => setScope(e.target.value as 'open' | 'done' | 'all')}
            >
              <option value="open">{translate('未完成')}</option>
              <option value="done">{translate('已结束')}</option>
              <option value="all">{translate('全部订单')}</option>
            </select>
            <select
              aria-label={translate('营业日批次')}
              value={dayFilter}
              onChange={(e) => filterDay(e.target.value)}
            >
              <option value="">{translate('所有营业日')}</option>
              {state.days.map((d) => (
                <option key={d.id} value={d.id}>
                  {dateText(d.date)} · {clock(d.opened, d.id)} · {d.id.slice(0, 6)}
                </option>
              ))}
            </select>
          </div>
          {phone?.hint && <p role="status">{translate(phone.hint)}</p>}
          {!results.length && <p>{translate(state.orders.length ? '没有匹配的订单' : '暂无订单')}</p>}
          <div className="order-history-grid">
            {results.map((o) => {
              const progress = state.kitchenProgress?.find((row) => row.orderId === o.id)
              const open = unfinished(o)
              const paid = !!(o.payment || o.status === 'paid')
              return (
                <article
                  key={o.id}
                  className={
                    'order-card' + (o.status === 'cancelled' ? ' cancelled' : open ? '' : ' done')
                  }
                >
                  <details>
                    <summary>
                      <span className="order-card-main">
                        <b>{translate(orderLabel(o))}</b>
                        {sourceLine(o) && <span>{sourceLine(o)}</span>}
                        <span>{whenLine(o, zone(o.dayId), progress)}</span>
                        <span className="order-card-flags">
                          <span>{translate(paid ? '已付款' : '未付款')}</span>
                          {o.collection && (
                            <span>{translate(o.collection.ready ? '已备好' : '未备好')}</span>
                          )}
                          {o.collection && (
                            <span>{translate(o.collection.collected ? '已取餐' : '未取餐')}</span>
                          )}
                          <span>
                            {o.portions.filter((p) => p.status !== 'cancelled').length} {translate('份')}
                          </span>
                        </span>
                      </span>
                      <span className="order-card-side">
                        <b>{translate(prepLabel(o, progress))}</b>
                        <span>
                          {translate(paid ? '已收' : '应收')}{' '}
                          {money(
                            paid
                              ? (o.payment?.paid ?? o.total)
                              : (o.check?.due ?? o.total + (o.splitPaid ?? 0)),
                          )}
                        </span>
                      </span>
                    </summary>
                    <small>
                      {translate('订单')} {o.id}{' '}
                      {translate(
                        o.mode &&
                          (o.collection?.source === 'phone' ? ' · 电话' : ' · 柜台') +
                            ' · 营业日批次 ' +
                            o.dayId.slice(0, 6),
                      )}
                    </small>
                    {o.mode === 'toGo' && (
                      <p className="break-all">
                        {o.collection ? (
                          <>
                            {displayDue(o.collection)} {o.collection.name}{' '}
                            {o.collection.tail && '(***) ***-' + o.collection.tail} ·{' '}
                            {translate(
                              o.status === 'cancelled'
                                ? '已撤单'
                                : o.collection.collected
                                  ? '已取餐 ' +
                                    stamp(o.collection.collected, o.collection.zone) +
                                    ' · ' +
                                    o.collection.actor +
                                    ' · ' +
                                    o.collection.terminal
                                  : o.collection.ready
                                    ? '已备好'
                                    : o.collection.queued
                                      ? '待制作'
                                      : '未送厨',
                            )}
                          </>
                        ) : (
                          translate('历史交付状态未知')
                        )}
                      </p>
                    )}
                    <ContactButton api={api} order={o} />
                    {o.tableId && o.server && (
                      <p>
                        {translate('开桌服务员')} {o.originalServer ?? '—'} · {translate('当前负责人')}{' '}
                        {o.server}
                      </p>
                    )}
                    {o.tableId && o.check && state.service && (
                      <CreditPreview order={o} credit={state.service.credit} />
                    )}
                    <Lines order={o} showCancelled />
                    {state.paidNotes && <PaidNotes api={api} order={o} />}
                    {!lookup &&
                      forOrder(state, o).map((r) => (
                        <PaymentTrail key={r.id} receipt={r} state={state} />
                      ))}
                    {Array.from(
                      Map.groupBy(
                        state.tasks.filter((task) => task.orderId === o.id),
                        (task) => task.batchNo,
                      ),
                      ([batchNo, tasks]) => (
                        <div className="row pt-3" key={batchNo}>
                          <span>
                            {translate('第')} {batchNo} {translate('批 ·')}{' '}
                            {clock(tasks[0]!.created, o.dayId)} · {tasks.length} {translate('份')}
                          </span>
                          <b>
                            {translate('送出时')}{' '}
                            {money(tasks.reduce((n, t) => n + t.snapshot.total, 0))}
                          </b>
                        </div>
                      ),
                    )}
                    {state.tasks.filter((t) => t.orderId === o.id && byTask.has(t.id)).map(trail)}
                    {o.check && (
                      <p className="pt-3">
                        {translate(o.check.status === 'cancelled' ? '账单已撤销' : '已送应收')}{' '}
                        {money(o.check.due)} {translate('·\n                  未送')} {o.unsentCount}{' '}
                        {translate('份')}
                      </p>
                    )}
                    {state.m7?.ops
                      .filter((op) => !op.legacy && op.orderIds.includes(o.id))
                      .map((op) => (
                        <Operation
                          key={op.id}
                          op={op}
                          state={state}
                          tipsOnly
                          {...(o.status === 'paid' &&
                          api.station &&
                          api.station.session.role !== 'server'
                            ? { api }
                            : {})}
                        />
                      ))}
                    {o.payment && !mixedReceipt(state, o.payment.id) && (
                      <div className="pt-4">
                        <p>
                          {translate('收款流水')} {o.payment.id} · {o.payment.at}
                        </p>
                        {o.payment.external ? (
                          <ExternalPayment value={o.payment.external} />
                        ) : (
                          <>
                            {translate('收到现金')} {money(o.payment.tendered)} {translate('· 找零')}{' '}
                            {money(o.payment.change)} {translate('· 净收')} {money(o.payment.paid)}
                          </>
                        )}
                        {o.payment.collectedBy && (
                          <p>
                            {o.payment.tableId} {translate('收款人')} {o.payment.collectedBy}
                          </p>
                        )}
                      </div>
                    )}
                  </details>
                  <div className="order-card-actions">
                    {open && (o.mode || o.tableId) && activeOrder(o) && (
                      <button className="secondary" onClick={() => go('floor', o.id)}>
                        {translate('续点')} {translate(orderLabel(o))}
                      </button>
                    )}
                    {o.collection?.queued && !o.collection.collected && o.status !== 'cancelled' && (
                      <button className="primary" onClick={() => go('pickup')}>
                        {translate('去取餐')}
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        </>
      )}
      {page === 'audit' && (
        <>
          {!state.audit.length && <p>{translate('暂无操作')}</p>}
          {state.audit.map((a) => (
            <details key={a.seq}>
              <summary>
                <span>
                  #{a.seq} · {date(a.dayId)} {clock(a.at, a.dayId)} ·{' '}
                  {translate(
                    a.kind === 'pickup' && a.outcome === 'success'
                      ? a.detail.includes('pickup collect')
                        ? '确认交付'
                        : a.detail.includes('pickup undo')
                          ? '撤回备好'
                          : '标记备好'
                      : labels[a.kind],
                  )}
                </span>
                <span>
                  {a.actor} · {a.terminal} ·{' '}
                  <b className={a.outcome === 'success' ? 'online' : 'warning'}>
                    {translate(a.outcome === 'success' ? '成功' : messages[a.detail as ErrorCode])}
                  </b>
                </span>
              </summary>
              <div className="break-all">
                {translate('对象')} {a.entityId}
                <br />
                {translate('命令')} {a.commandId}
                <br />
                {translate('请求')} {a.requestId}
                <br />
                {translate('营业日')} {a.dayId} · {a.at}
                <br />
                {a.detail}
                {a.outcome === 'success' &&
                  state.tasks
                    .filter(
                      (t) =>
                        t.commandId === a.commandId ||
                        byTask.get(t.id)?.some((ticket) => ticket.commandId === a.commandId),
                    )
                    .map(trail)}
              </div>
            </details>
          ))}
        </>
      )}
      {page === 'report' && (
        <>
          {settlement && (
            <article className="record">
              <h2>日结检查</h2>
              <p>
                {active
                  ? '先处理未结账、待查款和未交接班次，再点击日结查看封存预览。'
                  : '当前无营业中的批次，可查看下方历史日结报告。'}
              </p>
              <button className="secondary" onClick={() => go('drawer')}>
                查看钱箱交接
              </button>
            </article>
          )}
          {active && (
            <article className="record">
              <div className="row">
                <h2>
                  {dateText(active.date)} {translate('· 营业中')}
                </h2>
                {!!carry.length && (
                  <button className="secondary" onClick={() => go('pickup')}>
                    {translate('已付未取')} {carry.length} {translate('单')}
                  </button>
                )}
                <button className="primary" onClick={() => setClosing(active.id)}>
                  {translate('日结')}
                </button>
              </div>
              <p>
                {translate('已结')}{' '}
                {state.orders.filter((o) => o.dayId === active.id && o.status === 'paid').length}{' '}
                {translate('单 · 净收')}{' '}
                {signed(
                  state.m7?.totals.net ??
                    sales.reduce((n, o) => n + o.payment!.paid, 0) +
                      (state.settlements
                        ?.filter((s) => s.dayId === active.id)
                        .reduce((n, s) => n + s.paid, 0) ?? 0),
                )}{' '}
                {translate('·\n                未结')} {open.length} {translate('单')}
              </p>
              {state.m7 && <PaymentSummary totals={state.m7.totals} simulation={state.m7.simulation} />}
              {clearAction}
              {open.map((o) => (
                <button key={o.id} className="secondary mt-3 mr-3" onClick={() => go('floor', o.id)}>
                  {translate('处理')} {translate(orderLabel(o))} · {money(o.total)}
                </button>
              ))}
            </article>
          )}
          {!state.days.length && <p>{translate('暂无营业日')}</p>}
          {state.days.map(
            (d) =>
              d.report && (
                <article className="record" key={d.id}>
                  <h2>
                    {dateText(d.date)} {translate('· 已日结')}
                  </h2>
                  <small>
                    {clock(d.opened, d.id)} — {clock(d.closed!, d.id)} · {d.id}
                  </small>
                  {d.report.byService && (
                    <p className="mt-3">
                      {translate('按桌')} {money(d.report.byService.table)} {translate('· 外带')}{' '}
                      {money(d.report.byService.toGo)} {translate('·\n                      店内快餐')}{' '}
                      {money(d.report.byService.eatIn)}{' '}
                      {translate(
                        d.report.byService.pickup !== undefined &&
                          ' · 预约自取 ' + money(d.report.byService.pickup),
                      )}
                    </p>
                  )}
                  <p className="mt-3">
                    {translate('折前')} {money(d.report.gross ?? d.report.subtotal)} ·{' '}
                    {translate('优惠')} {money(d.report.discount ?? 0)}
                  </p>
                  <div className="mt-5 grid grid-cols-4 gap-5">
                    {Object.entries({
                      有效订单: d.report.orders + ' 单',
                      净销售: money(d.report.subtotal),
                      税额: money(d.report.tax),
                      应收: money(d.report.due),
                      ...(!d.report.m7
                        ? {
                            收到现金: money(d.report.tendered),
                            找零: money(d.report.change),
                            现金净收: money(d.report.net),
                          }
                        : {}),
                    }).map(([title, v]) => (
                      <div key={title}>
                        <small>{translate(title)}</small>
                        <h2>{v}</h2>
                      </div>
                    ))}
                  </div>
                  {d.report.sources && (
                    <p>
                      外部已付 {(d.report.sources.external / 100).toFixed(2)} · 其中菜品及税{' '}
                      {(d.report.sources.principal / 100).toFixed(2)} · 本店另收配送费{' '}
                      {(d.report.sources.fees / 100).toFixed(2)}
                    </p>
                  )}
                  {d.report.m7 && (
                    <PaymentSummary totals={d.report.m7} simulation={!!state.m7?.simulation} />
                  )}
                  {state.m7?.ops
                    .filter((op) => !op.legacy && op.dayId === d.id)
                    .map((op) => (
                      <Operation key={op.id} state={state} op={op} />
                    ))}
                  {d.report.metrics && (
                    <BatchReport metrics={d.report.metrics} state={state} zone={zone(d.id)} />
                  )}
                </article>
              ),
          )}
          {vacancy && <VacancyDialog api={api} item={vacancy} close={() => setVacancy(undefined)} />}
          {!!preview.length && (
            <ClearDialog api={api} sessions={preview} close={() => setPreview([])} batch />
          )}
          {closing && active?.id === closing && (
            <Closing
              api={api}
              state={state}
              active={active}
              carry={carry}
              clearAction={clearAction}
              close={() => setClosing('')}
            />
          )}
        </>
      )}
    </section>
  )
}
