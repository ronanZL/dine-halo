import { useState } from 'react'
import { messages, type State, type KitchenTicket, type Task, type ErrorCode } from '@dinehalo/contracts'
import type { Store } from './api.ts'
import { labels, time, money, Modal, activeOrder, type Page } from './ui.tsx'
import { Lines } from './Order.tsx'
import { seatLabel } from './PortionEditor.tsx'
function ticketText(ticket: KitchenTicket) {
  const after = ticket.after
  if (!after)
    return ['撤销票', ticket.before.choices.map((c) => c.zh).join(' / ')].filter(Boolean).join(' · ')
  return (
    '改菜票 · ' +
    ticket.before.choices
      .map((c, i) => (c.id === after.choices[i]?.id ? null : c.zh + ' → ' + after.choices[i]?.zh))
      .filter(Boolean)
      .join(' · ')
  )
}
function Trail({ task, tickets, zone }: { task: Task; tickets: KitchenTicket[]; zone: string }) {
  return (
    <div className="review mt-3">
      <b>
        原制作任务 · 第 {task.batchNo} 批 · {seatLabel(task.seatNo)} · {task.snapshot.zh}{' '}
        {task.snapshot.choices.map((c) => c.zh).join(' / ')}
      </b>
      <small className="block">
        份号 {task.portionId} · 任务 {task.id}
      </small>
      {tickets.map((t) => (
        <div key={t.commandId} className="ticket-note">
          <b className={t.after ? 'online' : 'warning'}>{ticketText(t)}</b> · {seatLabel(t.seatNo)} ·{' '}
          {time(t.created, zone)}
          <p>
            {money(t.before.total)} → {money(t.after?.total ?? 0)} · {t.reason}
            {t.approvedBy ? ' · 批准人 ' + t.approvedBy : ''}
          </p>
          {t.kind === 'void' && (
            <p>
              {t.restock
                ? '返还 1 份 · ' + t.restock.reason + ' · 批准人 ' + t.restock.approvedBy
                : '未返还库存'}
            </p>
          )}
          <small>命令 {t.commandId}</small>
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
  page: Exclude<Page, 'floor'>
}) {
  const [closing, setClosing] = useState('')
  const clock = (at: string) => time(at, state.store.zone)
  const active = state.days.find((d) => !d.closed)
  const date = (id: string | null) => state.days.find((d) => d.id === id)?.date ?? '—'
  const sales = state.orders.filter((o) => o.dayId === active?.id && o.payment)
  const open = state.orders.filter(activeOrder)
  const byTask = Map.groupBy(state.tickets, (t) => t.taskId)
  const trail = (task: Task) => (
    <Trail key={task.id} task={task} tickets={byTask.get(task.id) ?? []} zone={state.store.zone} />
  )
  const headings = { history: '订单历史', audit: '业务审计', kitchen: '厨房任务', report: '营业报表' }
  return (
    <section className="workspace h-full">
      <div className="row mb-5">
        <h1>{headings[page]}</h1>
        <small>{page === 'kitchen' ? '待处理仅表示已排队 · 未连接打印机' : state.store.zone}</small>
      </div>
      {page === 'history' && (
        <>
          {!state.orders.length && <p>暂无订单</p>}
          {state.orders.map((o) => (
            <details key={o.id}>
              <summary>
                <span>
                  {o.tableId} · {date(o.dayId)} {clock(o.created)} ·{' '}
                  {o.portions.filter((p) => p.status !== 'cancelled').length} 份
                </span>
                <span>
                  {o.status === 'cancelled'
                    ? '已撤销'
                    : o.payment
                      ? '已结清'
                      : o.check
                        ? '已送厨'
                        : '点餐中'}{' '}
                  · {money(o.total)}
                </span>
              </summary>
              <small>订单 {o.id}</small>
              <Lines order={o} showCancelled />
              {Array.from(
                Map.groupBy(
                  state.tasks.filter((task) => task.orderId === o.id),
                  (task) => task.batchNo,
                ),
                ([batchNo, tasks]) => (
                  <div className="row pt-3" key={batchNo}>
                    <span>
                      第 {batchNo} 批 · {clock(tasks[0]!.created)} · {tasks.length} 份
                    </span>
                    <b>送出时 {money(tasks.reduce((n, t) => n + t.snapshot.total, 0))}</b>
                  </div>
                ),
              )}
              {state.tasks.filter((t) => t.orderId === o.id && byTask.has(t.id)).map(trail)}
              {o.check && (
                <p className="pt-3">
                  {o.check.status === 'cancelled' ? '账单已撤销' : '已送应收'} {money(o.check.due)} ·
                  未送 {o.unsentCount} 份
                </p>
              )}
              {o.payment && (
                <div className="pt-4">
                  收到现金 {money(o.payment.tendered)} · 找零 {money(o.payment.change)} · 净收{' '}
                  {money(o.payment.paid)}
                </div>
              )}
            </details>
          ))}
        </>
      )}
      {page === 'audit' && (
        <>
          {!state.audit.length && <p>暂无操作</p>}
          {state.audit.map((a) => (
            <details key={a.seq}>
              <summary>
                <span>
                  #{a.seq} · {date(a.dayId)} {clock(a.at)} · {labels[a.kind]}
                </span>
                <span>
                  {a.actor} · {a.terminal} ·{' '}
                  <b className={a.outcome === 'success' ? 'online' : 'warning'}>
                    {a.outcome === 'success' ? '成功' : messages[a.detail as ErrorCode]}
                  </b>
                </span>
              </summary>
              <div className="break-all">
                对象 {a.entityId}
                <br />
                命令 {a.commandId}
                <br />
                请求 {a.requestId}
                <br />
                营业日 {a.dayId} · {a.at}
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
          {!state.tasks.length && <p>暂无厨房任务</p>}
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
                        {order?.tableId} · 第 {t.batchNo} 批 · 第 {number} 份 ·{' '}
                        {seatLabel(ticket.seatNo)} · {p.zh} · {ticketText(ticket)}
                      </b>
                      <span>
                        {clock(created)} · <span className="badge">待处理</span>
                      </span>
                    </summary>
                    <p>
                      {ticket.after ? '只调整列出的选项，其余不重做。' : '撤销该份，按最新配置核对。'}
                    </p>
                    {trail(t)}
                  </details>
                )
              return (
                <details key={t.id}>
                  <summary>
                    <b>
                      {order?.tableId} · 第 {t.batchNo} 批 · {t.seatNo ? t.seatNo + ' 号座' : '共享'} ·{' '}
                      {p.zh} {p.choices.length > 0 && '· ' + p.choices.map((o) => o.zh).join(' / ')} · 第{' '}
                      {number} 份{byTask.has(t.id) ? ' · 原票有变更' : ''}
                    </b>
                    <span>
                      {clock(t.created)} · <span className="badge">待处理</span>
                    </span>
                  </summary>
                  {byTask.has(t.id) && trail(t)}
                  {t.created}
                  <br />
                  任务 {t.id}
                  <br />
                  订单 {t.orderId}
                  <br />
                  份号 {t.portionId}
                  <br />
                  命令 {t.commandId}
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
                <h2>{active.date} · 营业中</h2>
                <button className="primary" onClick={() => setClosing(active.id)}>
                  日结
                </button>
              </div>
              <p>
                已结 {sales.length} 单 · 净收 {money(sales.reduce((n, o) => n + o.payment!.paid, 0))} ·
                未结 {open.length} 桌
              </p>
            </article>
          )}
          {!state.days.length && <p>暂无营业日</p>}
          {state.days.map(
            (d) =>
              d.report && (
                <article className="record" key={d.id}>
                  <h2>{d.date} · 已日结</h2>
                  <small>
                    {clock(d.opened)} — {clock(d.closed!)} · {d.id}
                  </small>
                  <div className="mt-5 grid grid-cols-4 gap-5">
                    {Object.entries({
                      订单: d.report.orders + ' 单',
                      税前销售: money(d.report.subtotal),
                      税额: money(d.report.tax),
                      应收: money(d.report.due),
                      收到现金: money(d.report.tendered),
                      找零: money(d.report.change),
                      现金净收: money(d.report.net),
                    }).map(([title, v]) => (
                      <div key={title}>
                        <small>{title}</small>
                        <h2>{v}</h2>
                      </div>
                    ))}
                  </div>
                </article>
              ),
          )}
          {closing && active?.id === closing && (
            <Modal title="确认日结" close={() => setClosing('')} api={api}>
              <p className="py-6">
                {open.length ? '仍有未结桌台，请先结账。' : '日结将封存本批次报表，已结数据无法修改。'}
              </p>
              <button
                className="primary w-full"
                disabled={!!open.length || api.busy || api.offline || !!api.uncertain}
                onClick={() => void api.submit({ kind: 'closeDay', dayId: closing })}
              >
                确认日结
              </button>
            </Modal>
          )}
        </>
      )}
    </section>
  )
}
