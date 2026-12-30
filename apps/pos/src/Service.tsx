import { staffLabel, candidatesForService } from './identity/staff.ts'
import { useState } from 'react'
import {
  demoStaff,
  demoManager,
  type Staff,
  type ServicePolicy,
  type DiningView,
  type OrderView,
  type State,
} from '@dinehalo/contracts'
import { t as translate } from './translate.ts'
import { activeOrder, money, Modal, HoldTime, time, countText } from './ui.tsx'
import type { Store } from './api.ts'
import './service.css'
import { seatLabel } from './PortionEditor.tsx'
import { splitStatus } from './Split.tsx'

export function Actor({ api }: { api: Store }) {
  return (
    <select
      className="actor"
      aria-label={translate('演示操作人')}
      value={api.actor}
      disabled={api.busy || !!api.uncertain}
      onChange={(e) => api.switchActor(e.target.value as Staff)}
    >
      {demoStaff.map((s) => (
        <option key={s}>{s}</option>
      ))}
    </select>
  )
}

const rules = {
  handoff: ['交接审批', { direct: '直接交接', receiver: '接收人确认', manager: '经理批准' }],
  assistance: ['协助权限', { open: '允许协助', owner: '仅负责人', approval: '批准后协助' }],
  credit: ['业绩归属', { item: '按菜品归属', original: '原服务员', last: '最后负责人' }],
} as const
export function CreditPreview({ order, credit }: { order: OrderView; credit: ServicePolicy['credit'] }) {
  const totals = new Map<string, number>()
  for (const p of order.portions) {
    if (p.status !== 'sent') continue
    const server =
      (credit === 'item' ? p.creditedTo : credit === 'original' ? order.originalServer : order.server) ??
      translate('未指定')
    totals.set(server, (totals.get(server) ?? 0) + p.total)
  }
  if (!totals.size) return null
  return (
    <section aria-label={translate('业绩归属')} className="flex flex-wrap gap-3 py-3">
      <b>
        {translate('业绩归属')} · {translate(rules.credit[1][credit])}
      </b>
      {Array.from(totals, ([server, total]) => (
        <span key={server}>
          {server} {money(total)}
        </span>
      ))}
    </section>
  )
}
export function ServiceSettings({ api, policy }: { api: Store; policy: ServicePolicy }) {
  const [draft, set] = useState<ServicePolicy>()
  const current = draft ?? policy
  const stale = current.version !== policy.version
  return (
    <section className="service">
      <h2>{translate('服务规则')}</h2>
      <div className="flex flex-wrap gap-3">
        {(Object.keys(rules) as (keyof typeof rules)[]).map((key) => {
          const [label, options] = rules[key]
          return (
            <label key={key}>
              {translate(label)}
              <select
                aria-label={translate(label)}
                value={current[key]}
                onChange={(e) => set({ ...current, [key]: e.target.value })}
              >
                {Object.entries(options).map(([k, v]) => (
                  <option key={k} value={k}>
                    {translate(v)}
                  </option>
                ))}
              </select>
            </label>
          )
        })}
      </div>
      <div className="row">
        {stale && (
          <button className="warning" onClick={() => set(undefined)}>
            {translate('配置已更新，请重新核对')}
          </button>
        )}
        <button
          className="secondary"
          disabled={stale || !draft || api.busy || api.offline || !!api.uncertain}
          onClick={async () => {
            if (await api.submit({ kind: 'servicePolicy', ...current })) set(undefined)
          }}
        >
          {translate('保存服务规则')}
        </button>
      </div>
    </section>
  )
}
export function Assistance({
  api,
  order,
  policy,
}: {
  api: Store
  order: OrderView
  policy: ServicePolicy
}) {
  return (
    <div className="service flex flex-wrap items-center gap-3">
      <span>
        {translate('当前负责人')} <b>{staffLabel(api.state, order.server)}</b>
      </span>
      {api.actor !== order.server &&
        (policy.assistance === 'approval' && !api.station ? (
          <label>
            {translate('协助批准人')}
            <select
              aria-label={translate('协助批准人')}
              value={api.assistedBy(order) ?? ''}
              onChange={(e) =>
                api.approve(
                  e.target.value
                    ? {
                        id: order.id,
                        version: order.version,
                        policy: policy.version,
                        by: e.target.value as Staff,
                      }
                    : undefined,
                )
              }
            >
              <option value="">{translate('仅限本次操作')}</option>
              {demoStaff
                .filter((s) => s === order.server || s === demoManager)
                .map((s) => (
                  <option key={s}>{s}</option>
                ))}
            </select>
          </label>
        ) : (
          <span className="badge">
            {translate(
              !order.server && policy.assistance === 'owner'
                ? '请先交接给负责人'
                : rules.assistance[1][policy.assistance],
            )}
          </span>
        ))}
    </div>
  )
}

export function target({ sessionId, version, orderVersion }: DiningView) {
  return { sessionId, version, orderVersion }
}
export function summarize(state: State, s: DiningView) {
  const orders = state.orders.filter((o) => o.sessionId === s.sessionId)
  const active = orders.filter(activeOrder)
  const portions = active.flatMap((o) => o.portions)
  const ready = portions.filter((p) => p.status === 'unsent' && !p.heldAt).length
  const held = portions.filter((p) => p.heldAt)
  const due = active.reduce((sum, o) => sum + (o.check?.status === 'open' ? o.check.due : 0), 0)
  return { s, orders, ready, held, due }
}
function approvalText(detail: string) {
  try {
    const data = JSON.parse(detail)
    const by = data?.approvedBy ?? data?.request?.approvedBy
    const reason = data?.reason ?? data?.request?.reason
    return [
      typeof by === 'string' ? translate('批准人') + ' ' + by : '',
      typeof reason === 'string' ? reason : '',
    ]
      .filter(Boolean)
      .join(' · ')
  } catch {
    return ''
  }
}
export function Preview({
  state,
  rows,
  detailed = false,
}: {
  state: State
  rows: ReturnType<typeof summarize>[]
  detailed?: boolean
}) {
  if (!rows.length) return null
  return (
    <>
      {rows.map(({ s, orders, ready, held, due }) => {
        const ids = new Set<string>(orders.map((o) => o.id))
        const splits = state.splits?.filter((p) => p.orderIds.some((id) => ids.has(id)))
        const settled =
          state.settlements?.flatMap((r) =>
            r.bills.flatMap((b) => {
              const lines = b.lines.filter((l) => ids.has(l.orderId))
              return lines.length
                ? [{ id: r.id, number: b.number, paid: lines.reduce((sum, l) => sum + l.total, 0) }]
                : []
            }),
          ) ?? []
        const pending = state.closing?.pending?.filter(
          (p) =>
            settled.some((b) => b.id === p.paymentId) ||
            orders.some((o) => o.payment?.id === p.paymentId),
        )
        const tasks = state.tasks.filter((t) => orders.some((o) => o.id === t.orderId))
        const tickets = state.tickets.filter(
          (t) => t.approvedBy && tasks.some((task) => task.id === t.taskId),
        )
        return (
          <section className="review" key={s.sessionId}>
            <div className="row">
              <b>
                {s.groupId && s.sourceTableId !== s.tableId && s.sourceTableId + ' → '}
                {s.tableId} · {staffLabel(state, s.server)}
              </b>
              <b>
                {translate('已收')} {money(s.paid)} · {translate('未收')} {money(due)}
              </b>
            </div>
            <p>
              {translate('在座')} {s.present ?? '—'} / {translate('累计')} {s.guests ?? '—'} ·{' '}
              {translate('开桌服务员')} {s.originalServer ? staffLabel(state, s.originalServer) : '—'} ·{' '}
              {time(s.started, state.store.zone)}
            </p>
            <p>
              {translate('待送')} {countText(ready, '份')} · {translate('暂缓')}{' '}
              {countText(held.length, '份')}
            </p>
            {held.map((p) => (
              <p key={p.id}>
                {p.code} · <HoldTime since={p.heldAt!} />
              </p>
            ))}
            {pending?.map((p) => (
              <p className="warning break-all" key={p.paymentId}>
                {translate('收款待核实')} · {p.terminal} · {p.paymentId} · {translate('请勿重复收款')}
              </p>
            ))}
            {settled.map((b) => (
              <p key={b.id + '-' + b.number}>
                {translate('已付锁定')} · {translate('账单')} {b.number} · {money(b.paid)}
              </p>
            ))}
            {splits?.map((split) => (
              <div key={split.id}>
                <b className={!split.confirmed ? 'warning' : ''}>{translate(splitStatus(split))}</b>
                {split.bills.map((b) => (
                  <p key={b.id}>
                    {translate('账单')} {b.number} {b.name} · {money(b.total)}
                  </p>
                ))}
                {split.unassigned.length > 0 && (
                  <p>
                    {translate('待分配')} {countText(split.unassigned.length, '份')}
                  </p>
                )}
              </div>
            ))}
            {orders.map((o) => (
              <div key={o.id}>
                {detailed && (
                  <details>
                    <summary>
                      {translate('订单')} {o.id.slice(0, 8)} · {countText(o.portions.length, '份')} ·{' '}
                      {money(o.total)}
                    </summary>
                    <small className="break-all">{o.id}</small>
                    {o.portions.map((p) => (
                      <p key={p.id}>
                        {p.originTableId ?? s.tableId} · {translate(seatLabel(p.seatNo))} · {p.code} ·{' '}
                        {translate(
                          p.status === 'cancelled'
                            ? '已撤销'
                            : p.status === 'sent'
                              ? '已送厨'
                              : p.heldAt
                                ? '暂缓'
                                : '待送',
                        )}{' '}
                        · {money(p.total)} <small className="break-all">{p.id}</small>
                      </p>
                    ))}
                  </details>
                )}
                {o.check && (
                  <small className="break-all">
                    {translate('账单')} {o.check.id}
                  </small>
                )}
                <p>
                  {translate('已送批次')}{' '}
                  {[...new Set(tasks.filter((t) => t.orderId === o.id).map((t) => t.batchNo))].join(
                    ' / ',
                  ) || '—'}
                </p>
                {o.payment && (
                  <p>
                    {translate('已付锁定')} {o.payment.tableId} {money(o.payment.paid)} ·{' '}
                    {o.payment.collectedBy}
                  </p>
                )}
                {o.portions
                  .filter((p) => p.discount)
                  .map((p) => (
                    <p key={p.id}>
                      {p.code} · {translate('优惠')} {money(p.discount!)} {p.note}
                    </p>
                  ))}
                {state.audit
                  .filter((a) => a.entityId === o.id && a.kind === 'discount' && a.outcome === 'success')
                  .map((a) => (
                    <p key={a.seq}>
                      {translate('优惠')} · {time(a.at, state.store.zone)} ·{' '}
                      {approvalText(a.detail) || '—'}
                    </p>
                  ))}
              </div>
            ))}
            {tickets.map((t) => (
              <p key={t.commandId}>
                {translate('批准人')} {t.approvedBy} · {t.reason}
              </p>
            ))}
          </section>
        )
      })}
      <b>
        {countText(new Set(rows.map((r) => r.s.tableId)).size, '桌')} · {translate('在座')}{' '}
        {rows.reduce((n, r) => n + (r.s.present ?? 0), 0)}{' '}
        {rows.some((r) => r.s.present === null) && translate('人数待补')} · {translate('未收')}{' '}
        {money(rows.reduce((n, r) => n + r.due, 0))} · {translate('待送')}{' '}
        {rows.reduce((n, r) => n + r.ready, 0)} · {translate('暂缓')}{' '}
        {rows.reduce((n, r) => n + r.held.length, 0)}
      </b>
    </>
  )
}

function Transfer({ api, move, close }: { api: Store; move: boolean; close: () => void }) {
  const [state] = useState(api.state!)
  const all = state.dining!.sessions
  const sessions = move ? all.filter((s) => !s.groupId) : all
  const policy = state.service!
  const day = state.days.find((d) => !d.closed)!
  const [selected, setSelected] = useState<string[]>([])
  const [to, setTo] = useState('')
  const [confirmed, confirm] = useState(false)
  const current = api.state?.dining?.sessions ?? []
  const selectedSessions = sessions.filter((s) => selected.includes(s.tableId))
  const free = state.tables.filter(
    (t) => !all.some((s) => s.tableId === t.id) && !state.vacancies?.some((v) => v.tableId === t.id),
  )
  const stale = selectedSessions
    .filter(
      (s) =>
        !current.some(
          (n) =>
            n.sessionId === s.sessionId && n.version === s.version && n.orderVersion === s.orderVersion,
        ),
    )
    .map((s) => s.tableId)
  const occupied =
    move &&
    (current.some((s) => s.tableId === to) || api.state?.vacancies?.some((v) => v.tableId === to))
  const policyChanged = !move && policy.version !== api.state?.service?.version
  const need = !api.station && !move && policy.handoff !== 'direct'
  const disabled =
    api.offline ||
    !!api.uncertain ||
    api.busy ||
    !selectedSessions.length ||
    !to ||
    !!stale.length ||
    occupied ||
    policyChanged ||
    (need && !confirmed) ||
    (!move && selectedSessions.every((s) => s.server === to))
  async function save() {
    if (disabled) return
    const server = to as Staff
    const result = move
      ? await api.submit({
          kind: 'moveTable',
          dayId: day.id,
          ...target(selectedSessions[0]!),
          tableId: to,
        })
      : await api.submit({
          kind: 'handoff',
          dayId: day.id,
          targets: selectedSessions.map(target),
          server,
          policyVersion: policy.version,
          ...(api.station
            ? {}
            : policy.handoff === 'receiver'
              ? { confirmedBy: server }
              : policy.handoff === 'manager'
                ? { approvedBy: demoManager }
                : {}),
        })
    if (result) close()
  }
  const destination = move ? '目标桌台' : '接收服务员'
  const approvalLabel = policy.handoff === 'receiver' ? '接收人确认' : '演示经理批准'
  return (
    <Modal title={translate(move ? '转桌' : '服务员交接')} api={api} close={close}>
      <div className="service grid gap-3">
        {move ? (
          <label>
            {translate('原桌台')}
            <select
              aria-label={translate('原桌台')}
              value={selected[0] ?? ''}
              onChange={(e) => setSelected([e.target.value])}
            >
              <option value="">—</option>
              {sessions.map((s) => (
                <option key={s.tableId}>{s.tableId}</option>
              ))}
            </select>
          </label>
        ) : (
          <div className="flex flex-wrap gap-2">
            {sessions
              .filter((s, i) => sessions.findIndex((n) => n.tableId === s.tableId) === i)
              .map((s) => (
                <label className="secondary" key={s.sessionId}>
                  <input
                    type="checkbox"
                    aria-label={s.tableId}
                    checked={selected.includes(s.tableId)}
                    onChange={(e) => {
                      const ids = sessions
                        .filter((n) => (s.groupId ? n.groupId === s.groupId : n === s))
                        .map((n) => n.tableId as string)
                      setSelected(
                        e.target.checked
                          ? [...selected, ...ids]
                          : selected.filter((id) => !ids.includes(id)),
                      )
                      confirm(false)
                    }}
                  />
                  {s.tableId} · {staffLabel(state, s.server)}
                </label>
              ))}
          </div>
        )}
        <label>
          {translate(destination)}
          <select
            aria-label={translate(destination)}
            value={to}
            onChange={(e) => {
              setTo(e.target.value)
              confirm(false)
            }}
          >
            <option value="">—</option>
            {(move ? free.map((t) => t.id) : candidatesForService(state)).map((v) => (
              <option
                key={v}
                value={v}
                disabled={
                  !move && selectedSessions.length > 0 && selectedSessions.every((s) => s.server === v)
                }
              >
                {move ? v : staffLabel(state, v)}
              </option>
            ))}
          </select>
        </label>
        <Preview
          rows={selectedSessions.map((s) => summarize(state, s))}
          state={{ ...state, ...(api.state?.closing ? { closing: api.state.closing } : {}) }}
        />
        {need && (
          <label>
            <input
              type="checkbox"
              aria-label={translate(approvalLabel)}
              checked={confirmed}
              disabled={!to || !selectedSessions.length}
              onChange={(e) => confirm(e.target.checked)}
            />
            {translate(approvalLabel)} ·{' '}
            {policy.handoff === 'receiver' ? staffLabel(state, to) : demoManager}
          </label>
        )}
        {(stale.length > 0 || occupied) && (
          <p role="alert">
            {translate('桌台已变化')} · {stale.join(' / ')} {occupied && to}
          </p>
        )}
        {policyChanged && <p role="alert">{translate('配置已更新，请重新核对')}</p>}
        <div className="row">
          <button className="secondary" disabled={api.busy} onClick={close}>
            {translate('取消')}
          </button>
          <button className="primary" disabled={disabled} onClick={() => void save()}>
            {translate(move ? '确认转桌' : '确认交接')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function ServiceActions({ api }: { api: Store }) {
  const [action, set] = useState<string>()
  const sessions = api.state?.dining?.sessions ?? []
  return (
    <>
      {['转桌', '服务员交接'].map((label) => (
        <button
          className="secondary"
          key={label}
          disabled={
            !sessions.length ||
            (label === '转桌' &&
              (!sessions.some((s) => !s.groupId) ||
                new Set(sessions.map((s) => s.tableId)).size + (api.state?.vacancies?.length ?? 0) ===
                  api.state?.tables.length))
          }
          onClick={() => {
            api.clear()
            set(label)
          }}
        >
          {translate(label)}
        </button>
      ))}
      {action && <Transfer api={api} move={action === '转桌'} close={() => set(undefined)} />}
    </>
  )
}
