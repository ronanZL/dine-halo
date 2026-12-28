import { t as translate } from './translate.ts'
import { useState } from 'react'
import { messages, type State, type KitchenTicket, type Task, type ErrorCode } from '@dinehalo/contracts'
import type { Store } from './api.ts'
import { orderLabel, useNav, labels, time, money, Modal, activeOrder, type Page } from './ui.tsx'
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
        {translate('原制作任务 · 第')} {task.batchNo} {translate('批 ·')}{' '}
        {translate(service || seatLabel(task.seatNo))} · {dishName(task.snapshot)}{' '}
        {task.snapshot.choices.map(primaryName).join(' / ')}
      </b>
      <small className="block">
        {translate('份号')} {task.portionId} {translate('· 任务')} {task.id}
      </small>
      {tickets.map((t) => (
        <div key={t.commandId} className="ticket-note">
          <b className={t.after ? 'online' : 'warning'}>{ticketText(t)}</b> ·{' '}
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
  state,
  api,
  page,
}: {
  state: State
  api: Store
  page: Exclude<Page, 'floor' | 'quick' | 'book' | 'pickup'>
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
  const byTask = Map.groupBy(state.tickets, (t) => t.taskId)
  function service(task: Task) {
    const o = state.orders.find((o) => o.id === task.orderId)
    return o?.mode ? orderLabel(o) : ''
  }
  const results = state.orders.filter(
    (o) => (!dayFilter || dayFilter === o.dayId) && (!pickup || o.pickup === Number(pickup)),
  )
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
        <h1>{translate(headings[page])}</h1>
        <small>
          {translate(page === 'kitchen' ? '待处理仅表示已排队 · 未连接打印机' : state.store.zone)}
        </small>
      </div>
      {page === 'history' && (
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
                      : o.payment
                        ? '已结清'
                        : o.check
                          ? '已送厨'
                          : '点餐中',
                  )}{' '}
                  · {money(o.total)}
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
              <Lines order={o} showCancelled />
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
              {o.payment && (
                <div className="pt-4">
                  {translate('收到现金')} {money(o.payment.tendered)} {translate('· 找零')}{' '}
                  {money(o.payment.change)} {translate('· 净收')} {money(o.payment.paid)}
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
                        {translate(order && orderLabel(order))}{' '}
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
                      {translate(order && orderLabel(order))}{' '}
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
                {translate('已结')} {sales.length} {translate('单 · 净收')}{' '}
                {money(sales.reduce((n, o) => n + o.payment!.paid, 0))}{' '}
                {translate('·\n                未结')} {open.length} {translate('单')}
              </p>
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
                  <div className="mt-5 grid grid-cols-4 gap-5">
                    {Object.entries({
                      订单: d.report.orders + ' 单',
                      ...(d.report.gross === undefined
                        ? {}
                        : { 折前: money(d.report.gross), 优惠: money(d.report.discount ?? 0) }),
                      税前销售: money(d.report.subtotal),
                      税额: money(d.report.tax),
                      应收: money(d.report.due),
                      收到现金: money(d.report.tendered),
                      找零: money(d.report.change),
                      现金净收: money(d.report.net),
                    }).map(([title, v]) => (
                      <div key={title}>
                        <small>{translate(title)}</small>
                        <h2>{v}</h2>
                      </div>
                    ))}
                  </div>
                </article>
              ),
          )}
          {closing && active?.id === closing && (
            <Modal title={translate('确认日结')} close={() => setClosing('')} api={api}>
              {!!carry.length && (
                <p className="warning">
                  {translate('已付未取')} {translate(carry.map(orderLabel).join('、'))}{' '}
                  {translate('·\n                  确认日结后保留在取餐台，交付时无需再收款。')}
                </p>
              )}
              <p className="py-6">
                {translate(
                  open.length
                    ? '仍有未结订单，请先返回报表处理。'
                    : '日结将封存本批次报表，已结数据无法修改。',
                )}
              </p>
              <button
                className="primary w-full"
                disabled={!!open.length || api.busy || api.offline || !!api.uncertain}
                onClick={() =>
                  void api.submit({
                    kind: 'closeDay',
                    dayId: closing,
                    ...(carry.length ? { carry: carry.map((o) => o.id) } : {}),
                  })
                }
              >
                {translate('确认日结')}
              </button>
            </Modal>
          )}
        </>
      )}
    </section>
  )
}
