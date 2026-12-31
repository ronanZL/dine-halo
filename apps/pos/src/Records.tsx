import { Operation, PaymentSummary } from './Payments.tsx'
import { mixedReceipt, signed } from './payments.ts'
import { Closing, BatchReport, ExternalPayment } from './Closing.tsx'
import { t as translate } from './translate.ts'
import { useState } from 'react'
import { messages, type State, type KitchenTicket, type Task, type ErrorCode } from '@dinehalo/contracts'
import { ClearDialog } from './Floor.tsx'
import { PaymentTrail, forOrder, PaidNotes } from './Collections.tsx'
import { VacancyDialog, waitingSessions, type Vacancy } from './Groups.tsx'
import { CreditPreview } from './Service.tsx'
import type { DiningView } from '@dinehalo/contracts'
import type { Store } from './api.ts'
import { orderLabel, useNav, labels, time, money, activeOrder, type Page } from './ui.tsx'
import { ContactButton } from './Contact.tsx'
import { displayDue } from './Reservation.tsx'
import { primaryName, dateText, dishName, stamp } from './preferences.ts'
import { Lines } from './Order.tsx'
import { seatLabel } from './PortionEditor.tsx'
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
  page: Extract<Page, 'history' | 'report' | 'audit' | 'kitchen'>
}) {
  const go = useNav((s) => s.go)
  const [pickup, search] = useState('')
  const [dayFilter, filterDay] = useState('')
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
  const [view, switchView] = useState('订单历史')
  const [serial, filterSerial] = useState('')
  const receipts = state.settlements?.filter((r) => r.id.includes(serial.trim())) ?? []
  const results = state.orders
    .filter(
      (o) =>
        !serial.trim() ||
        o.payment?.id.includes(serial.trim()) ||
        forOrder(state, o).some((s) => s.id.includes(serial.trim())),
    )
    .filter((o) => (!dayFilter || dayFilter === o.dayId) && (!pickup || o.pickup === Number(pickup)))
  const trail = (task: Task) => (
    <Trail
      service={service(task)}
      key={task.id}
      task={task}
      tickets={byTask.get(task.id) ?? []}
      zone={zone(state.orders.find((o) => o.id === task.orderId)?.dayId)}
    />
  )
  const headings = { history: '订单历史', audit: '业务审计', kitchen: '厨房任务', report: '营业报表' }
  return (
    <section className="workspace h-full">
      <div className="row mb-5">
        <h1>{translate(page === 'history' ? view : headings[page])}</h1>
        <small>
          {translate(page === 'kitchen' ? '待处理仅表示已排队 · 未连接打印机' : state.store.zone)}
        </small>
      </div>
      {page === 'history' && state.settlements && (
        <>
          <div className="billing-tools mb-3">
            {['订单历史', '账单历史', '收款记录'].map((v) => (
              <button
                className={view === v ? 'primary' : 'secondary'}
                key={v}
                onClick={() => switchView(v)}
              >
                {translate(v)}
              </button>
            ))}
            <input
              className="finder"
              aria-label={translate('按流水查找')}
              placeholder={translate('按流水查找')}
              value={serial}
              onChange={(e) => filterSerial(e.target.value)}
            />
          </div>
          {(view !== '订单历史' || serial.trim()) &&
            state.m7?.ops
              .filter(
                (o) =>
                  !o.legacy &&
                  [o.id, o.paymentId, o.settlementId, ...o.shares.map((s) => s.billId)].some((id) =>
                    id?.includes(serial.trim()),
                  ),
              )
              .map((op) => <Operation key={op.id} op={op} state={state} />)}
          {(view !== '订单历史' || serial.trim()) &&
            receipts.map((r) =>
              view === '账单历史' ? (
                r.bills.map((b) => <PaymentTrail key={b.id} state={state} receipt={r} billId={b.id} />)
              ) : (
                <PaymentTrail key={r.id} receipt={r} state={state} />
              ),
            )}
          {view !== '订单历史' &&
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
      {page === 'history' && view === '订单历史' && (
        <>
          {state.orders.some((o) => o.mode) && (
            <div className="flex gap-3 mb-4">
              <input
                className="finder"
                aria-label={translate('按取餐号查单')}
                placeholder={translate('按取餐号查单')}
                inputMode="numeric"
                value={pickup}
                onChange={(e) => search(e.target.value.trim())}
              />
              <select
                className="finder"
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
          )}
          {!results.length && <p>{translate('暂无订单')}</p>}
          {results.map((o) => (
            <details key={o.id}>
              <summary>
                <span>
                  {translate(orderLabel(o))} · {date(o.dayId)} {clock(o.created, o.dayId)} ·{' '}
                  {o.portions.filter((p) => p.status !== 'cancelled').length} {translate('份')}
                </span>
                <span>
                  {translate(
                    o.status === 'cancelled'
                      ? '已撤销'
                      : o.payment || o.status === 'paid'
                        ? '已结清'
                        : o.check
                          ? '已送厨'
                          : '点餐中',
                  )}{' '}
                  · {money(o.total + (o.splitPaid ?? 0))}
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
              {o.mode && activeOrder(o) && (
                <button className="secondary" onClick={() => go('floor', o.id)}>
                  {translate('续点')} {translate(orderLabel(o))}
                </button>
              )}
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
              {!serial.trim() &&
                forOrder(state, o).map((r) => <PaymentTrail key={r.id} receipt={r} state={state} />)}
              {Array.from(
                Map.groupBy(
                  state.tasks.filter((task) => task.orderId === o.id),
                  (task) => task.batchNo,
                ),
                ([batchNo, tasks]) => (
                  <div className="row pt-3" key={batchNo}>
                    <span>
                      {translate('第')} {batchNo} {translate('批 ·')} {clock(tasks[0]!.created, o.dayId)}{' '}
                      · {tasks.length} {translate('份')}
                    </span>
                    <b>
                      {translate('送出时')} {money(tasks.reduce((n, t) => n + t.snapshot.total, 0))}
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
                    {...(o.status === 'paid' && api.station && api.station.session.role !== 'server'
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
          ))}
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
      {page === 'kitchen' && (
        <>
          {!state.tasks.length && <p>{translate('暂无厨房任务')}</p>}
          {state.tasks
            .flatMap((t) => [
              { t, ticket: null as KitchenTicket | null, created: t.created },
              ...(byTask.get(t.id) ?? []).map((ticket) => ({ t, ticket, created: ticket.created })),
            ])
            .sort((a, b) => a.created.localeCompare(b.created))
            .reverse()
            .map(({ t, ticket, created }) => {
              const order = state.orders.find((o) => o.id === t.orderId)
              const p = t.snapshot
              const number = (order?.portions.findIndex((line) => line.id === t.portionId) ?? -1) + 1
              if (ticket)
                return (
                  <details key={'ticket-' + ticket.commandId} className={'ticket ' + ticket.kind}>
                    <summary>
                      <b className={ticket.after ? 'online' : 'warning'}>
                        {translate(ticket.tableId ?? (order && orderLabel(order)))}{' '}
                        {translate(order?.collection?.due && ' · 预计 ' + displayDue(order.collection))}{' '}
                        {translate('· 第')} {t.batchNo} {translate('批 · 第')} {number}{' '}
                        {translate('份 ·')}{' '}
                        {translate(
                          order?.mode
                            ? order.collection?.source === 'phone'
                              ? '电话'
                              : '柜台'
                            : seatLabel(ticket.seatNo),
                        )}{' '}
                        · {dishName(p)} · {ticketText(ticket)}
                      </b>
                      <span>
                        {clock(created, order?.dayId)} ·{' '}
                        <span className="badge">{translate('待处理')}</span>
                      </span>
                    </summary>
                    <p>
                      {translate(
                        ticket.after ? '只调整列出的选项，其余不重做。' : '撤销该份，按最新配置核对。',
                      )}
                    </p>
                    {trail(t)}
                  </details>
                )
              return (
                <details key={t.id}>
                  <summary>
                    <b>
                      {translate(t.tableId ?? (order && orderLabel(order)))}{' '}
                      {translate(order?.collection?.due && ' · 预计 ' + displayDue(order.collection))}{' '}
                      {translate('· 第')} {t.batchNo} {translate('批 ·')}{' '}
                      {translate(
                        order?.mode
                          ? order.mode === 'toGo'
                            ? '打包'
                            : '店内用餐'
                          : t.seatNo
                            ? t.seatNo + ' 号座'
                            : '共享',
                      )}{' '}
                      · {p.station && p.station + ' · '}
                      {dishName(p)}{' '}
                      {translate(p.keep?.length ? '保留主菜 ' + p.keep.join('、') + ' 不重做 · ' : '')}
                      {p.note} {p.choices.length > 0 && '· ' + p.choices.map(primaryName).join(' / ')}{' '}
                      {translate('·\n                      第')} {number} {translate('份')}
                      {translate(byTask.has(t.id) ? ' · 原票有变更' : '')}
                    </b>
                    <span>
                      {clock(t.created, order?.dayId)} ·{' '}
                      <span className="badge">{translate('待处理')}</span>
                    </span>
                  </summary>
                  {byTask.has(t.id) && trail(t)}
                  {t.created}
                  <br />
                  {translate('任务')} {t.id}
                  <br />
                  {translate('订单')} {t.orderId}
                  <br />
                  {translate('份号')} {t.portionId}
                  <br />
                  {translate('命令')} {t.commandId}
                </details>
              )
            })}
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
