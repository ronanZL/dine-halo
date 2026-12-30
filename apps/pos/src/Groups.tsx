import { staffLabel, candidatesForService } from './identity/staff.ts'
import { useState } from 'react'
import { type Staff, type State, type DiningGroup, type DiningView } from '@dinehalo/contracts'
import { t as translate } from './translate.ts'
import { preferences } from './preferences.ts'
import { HoldTime, Modal, money, time, useNav } from './ui.tsx'
import { Preview, summarize, target } from './Service.tsx'
import type { Store } from './api.ts'
export function waitingSessions(state: State) {
  return (
    state.dining?.sessions.filter((s) =>
      s.groupId ? state.groups?.some((g) => g.id === s.groupId && g.settledAt) : s.settledAt,
    ) ?? []
  )
}

export function pendingPayment(api: Store, sessions: DiningView[]) {
  const state = api.state
  if (!state || !sessions.length) return false
  const ids = new Set(state.closing?.pending?.map((p) => p.paymentId))
  if (!ids.size && !api.pendingOrders.length) return false
  const orders = new Set(api.pendingOrders)
  for (const receipt of state.settlements ?? []) {
    if (ids.has(receipt.id))
      for (const bill of receipt.bills) for (const line of bill.lines) orders.add(line.orderId)
  }
  return state.orders.some(
    (o) =>
      (orders.has(o.id) || (o.payment && ids.has(o.payment.id))) &&
      sessions.some((s) => s.sessionId === o.sessionId),
  )
}

function selectField(
  label: string,
  options: readonly string[],
  value: string,
  select: (id: string) => void,
  staff?: State,
) {
  return (
    <label>
      {translate(label)}
      <select aria-label={translate(label)} value={value} onChange={(e) => select(e.target.value)}>
        <option value="">—</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {staff ? staffLabel(staff, o) : o}
          </option>
        ))}
      </select>
    </label>
  )
}

function changed(api: Store, rows: DiningView[]) {
  return rows.some(
    (s) =>
      !api.state?.dining?.sessions.some(
        (n) =>
          s.sessionId === n.sessionId &&
          s.version === n.version &&
          s.orderVersion === n.orderVersion &&
          s.groupId === n.groupId,
      ),
  )
}

export function Merge({ api, close }: { api: Store; close: () => void }) {
  const [state] = useState(api.state!)
  const candidates = state.dining!.sessions.filter((s) => !s.groupId)
  const [ids, set] = useState(['', ''])
  const [server, assign] = useState('')
  const rows = ids.flatMap((id) => candidates.filter((s) => s.tableId === id))
  const stale = changed(api, rows)
  const blocked =
    api.busy || api.offline || !!api.uncertain || stale || !server || rows.length !== ids.length
  async function save() {
    if (blocked) return
    if (
      await api.submit({
        kind: 'mergeTables',
        dayId: state.days.find((d) => !d.closed)!.id,
        targets: rows.map(target),
        server: server as Staff,
      })
    )
      close()
  }
  return (
    <Modal title={translate('合桌')} api={api} close={close}>
      <div className="service grid gap-3">
        <div className="flex flex-wrap gap-3">
          {ids.map((id, i) => (
            <div key={i} className="flex gap-2">
              {selectField(
                i === 0 ? '主桌' : i === 1 ? '关联桌' : '关联桌 ' + i,
                candidates.map((s) => s.tableId).filter((t) => !ids.includes(t) || t === id),
                id,
                (t) => {
                  set(ids.map((v, k) => (i === k ? t : v)))
                  if (i === 0) assign(candidates.find((s) => s.tableId === t)?.server ?? '')
                },
              )}
              {i > 1 && (
                <button className="secondary" onClick={() => set(ids.filter((_, k) => k !== i))}>
                  {translate('移除')}
                </button>
              )}
            </div>
          ))}
          {ids.length < candidates.length && (
            <button className="secondary" onClick={() => set([...ids, ''])}>
              {translate('再加一桌')}
            </button>
          )}
          {selectField('统一负责人', candidatesForService(state), server, assign, state)}
        </div>
        <p>{translate('各原单和账单独立保留')}</p>
        <Preview state={state} rows={rows.map((s) => summarize(state, s))} detailed />
        {stale && <p role="alert">{translate('桌台已变化，请重新核对')}</p>}
        <div className="row">
          <button className="secondary" disabled={api.busy} onClick={close}>
            {translate('取消')}
          </button>
          <button className="primary" disabled={blocked} onClick={() => void save()}>
            {translate('确认合桌')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function joinedLabel() {
  return preferences().language === 'en' ? translate('共同用餐') : translate('合桌')
}
export function GroupInfo({ group, state, view }: { group: DiningGroup; state: State; view: string }) {
  const rows = state
    .dining!.sessions.filter((s) => s.groupId === group.id)
    .map((s) => summarize(state, s))
  const held = rows.flatMap((r) => r.held.map((p) => p.heldAt!)).sort()
  const pending = rows.reduce((n, r) => n + r.ready, 0)
  return (
    <>
      <b>
        {joinedLabel()} {group.tableIds.join(' / ')}
      </b>
      {group.settledAt && <b>{translate('待清台')}</b>}
      {view === '金额' && (
        <strong>
          {translate('预计总额')}{' '}
          {money(
            group.paid +
              state.orders
                .filter(
                  (o) =>
                    group.sessionIds.includes(o.sessionId) &&
                    (o.status === 'draft' || o.status === 'sent'),
                )
                .reduce((n, o) => n + o.total, 0),
          )}
        </strong>
      )}
      {view === '时长' && <HoldTime since={group.started} />}
      {view === '票号' && <span>{rows.map((r) => r.s.ticket).join(' / ')}</span>}
      {view === '服务员' && <span>{staffLabel(state, rows[0]?.s.server)}</span>}
      <small>
        {translate('在座')} {group.present} · {translate('累计')} {group.guests}{' '}
        {group.unknown > 0 && translate('人数待补')}
      </small>
      <span>
        {translate('未收')} {money(group.due)}
        {group.paid > 0 && ' · ' + translate('已结') + ' ' + money(group.paid)}
      </span>
      <small>
        {translate('待送')} {pending} · {translate('暂缓')} {held.length}{' '}
        {held[0] && <HoldTime since={held[0]} />}
      </small>
    </>
  )
}

export function GroupDialog({
  api,
  group,
  close,
}: {
  api: Store
  group: DiningGroup
  close: () => void
}) {
  const [state] = useState(api.state!)
  const go = useNav((s) => s.go)
  const rows = state.dining!.sessions.filter((s) => s.groupId === group.id)
  const [page, setPage] = useState('共同用餐')
  const [from, source] = useState('')
  const [to, destination] = useState('')
  const [servers, assign] = useState<Record<string, string>>({})
  const [tables, place] = useState<Record<string, string>>({})
  const all = state.dining!.sessions
  const free = state.tables
    .filter(
      (t) => !all.some((s) => s.tableId === t.id) && !state.vacancies?.some((v) => v.tableId === t.id),
    )
    .map((t) => t.id)
  const displaced = rows.filter((s) => s.sourceTableId !== s.tableId)
  const restore = rows.map((s) => {
    const server = servers[s.sessionId] ?? s.previousServer
    const tableId = tables[s.sessionId]
    return {
      sessionId: s.sessionId,
      ...(server ? { server: server as Staff } : {}),
      ...(tableId ? { tableId } : {}),
    }
  })
  const stale =
    changed(api, rows) ||
    Object.values(tables).some(
      (id) =>
        id &&
        (api.state?.dining?.sessions.some((s) => s.tableId === id) ||
          api.state?.vacancies?.some((v) => v.tableId === id)),
    )
  const blocked = api.busy || api.offline || !!api.uncertain || stale
  const dayId = state.days.find((d) => !d.closed)!.id
  const targets = rows.map(target)
  const moving = rows.filter((s) => s.tableId === from)
  const portions = moving.flatMap(
    (s) =>
      state.orders.find((o) => o.id === s.orderId)?.portions.filter((p) => p.status === 'unsent') ?? [],
  )
  const shared = state.orders.some(
    (o) =>
      rows.some((s) => s.sessionId === o.sessionId) &&
      o.portions.some((p) => p.shared && p.status !== 'cancelled'),
  )
  const unmerge = page === '解除合桌'
  const disabled =
    blocked ||
    (unmerge
      ? shared || !!group.blockers.length || displaced.some((s) => !tables[s.sessionId])
      : !from || !to || from === to)
  async function submit() {
    if (disabled) return
    const result = unmerge
      ? await api.submit({ kind: 'unmergeTables', groupId: group.id, dayId, targets, restore })
      : await api.submit({
          kind: 'vacateTable',
          groupId: group.id,
          dayId,
          targets,
          tableId: from,
          toTableId: to,
          portionIds: portions.map((p) => p.id),
        })
    if (result) close()
  }
  async function enter(s: DiningView) {
    if (blocked) return
    if (s.orderId) go('floor', s.orderId)
    else {
      const result = await api.submit({
        kind: 'continueDining',
        dayId,
        sessionId: s.sessionId,
        version: s.version,
      })
      if (result) go('floor', result.entityId)
    }
  }
  return (
    <Modal title={translate(page)} api={api} close={close}>
      <div className="service grid gap-3">
        <div className="clear-summary">
          <GroupInfo state={state} group={group} view="金额" />
        </div>
        {stale && <p role="alert">{translate('桌台已变化，请重新核对')}</p>}
        {pendingPayment(api, rows) && <p className="warning">{translate('请到营业报表核对收款')}</p>}
        {page === '共同用餐' ? (
          <>
            {rows.map((s) => (
              <div key={s.sessionId} className="row">
                <button className="secondary" disabled={blocked} onClick={() => void enter(s)}>
                  {translate(s.orderId ? '进入' : '续点')} {s.sourceTableId} {translate('原单')}
                </button>
                <span>
                  {translate('当前位置')} {s.tableId} · {staffLabel(state, s.server)}
                </span>
                <b>{money(summarize(state, s).due)}</b>
              </div>
            ))}
            <div className="flex gap-3 flex-wrap">
              <button className="secondary" disabled={blocked} onClick={() => setPage('解除合桌')}>
                {translate('解除合桌')}
              </button>
              <button
                className="secondary"
                disabled={blocked || group.tableIds.length < 2}
                onClick={() => setPage('部分腾桌')}
              >
                {translate('部分腾桌')}
              </button>
              {group.settledAt && (
                <button
                  className="primary"
                  disabled={blocked || pendingPayment(api, rows)}
                  onClick={async () => {
                    if (
                      await api.submit({
                        kind: 'clearTables',
                        dayId,
                        targets: rows.map(({ sessionId, version }) => ({ sessionId, version })),
                      })
                    )
                      close()
                  }}
                >
                  {translate('确认清台')}
                </button>
              )}
            </div>
          </>
        ) : unmerge ? (
          <>
            {rows.map((s) => (
              <div key={s.sessionId} className="flex flex-wrap gap-3">
                {selectField(
                  s.sourceTableId + ' 负责人',
                  candidatesForService(state),
                  servers[s.sessionId] ?? s.previousServer ?? '',
                  (v) => assign({ ...servers, [s.sessionId]: v }),
                  state,
                )}
                {displaced.includes(s) &&
                  selectField(
                    s.sourceTableId + ' 恢复桌台',
                    free.filter((t) => !Object.values(tables).includes(t) || tables[s.sessionId] === t),
                    tables[s.sessionId] ?? '',
                    (v) => place({ ...tables, [s.sessionId]: v }),
                  )}
              </div>
            ))}
            {shared && <p role="alert">{translate('跨桌共享菜须先确认归属')}</p>}
            {group.blockers.map((reason) => (
              <p key={reason} className="warning">
                {translate(reason)}
              </p>
            ))}
          </>
        ) : (
          <>
            <div className="flex gap-3">
              {selectField('腾出桌台', group.tableIds, from, (id) => {
                source(id)
                if (id === to) destination('')
              })}
              {selectField(
                '保留桌台',
                group.tableIds.filter((id) => id !== from),
                to,
                destination,
              )}
            </div>
            <p>
              {translate('余客及全部未送菜品移至')} {to || '—'} · {portions.length} {translate('份')}
            </p>
            {portions.map((p) => (
              <small key={p.id}>
                {p.code} · {p.heldAt ? <HoldTime since={p.heldAt} /> : translate('待送')} · {p.id}
              </small>
            ))}
          </>
        )}
        <Preview state={state} rows={rows.map((s) => summarize(state, s))} detailed />
        {page !== '共同用餐' && (
          <div className="row">
            <button className="secondary" disabled={api.busy} onClick={close}>
              {translate('取消')}
            </button>
            <button className="primary" disabled={disabled} onClick={() => void submit()}>
              {translate(unmerge ? '确认解除' : '确认腾桌')}
            </button>
          </div>
        )}
      </div>
    </Modal>
  )
}

export type Vacancy = NonNullable<State['vacancies']>[number]
export function VacancyDialog({ api, item, close }: { api: Store; item: Vacancy; close: () => void }) {
  const day = api.state?.days.find((d) => !d.closed)
  const stale = !api.state?.vacancies?.some((v) => v.id === item.id)
  return (
    <Modal title={item.tableId + ' · ' + translate('腾桌清台')} api={api} close={close}>
      <p className="py-4">
        {translate('已腾桌')} · {time(item.at, day?.zone ?? 'UTC')} · <HoldTime since={item.at} />
      </p>
      {stale && <p role="alert">{translate('桌台已变化，请重新核对')}</p>}
      <button
        className="primary w-full"
        disabled={stale || !day || api.busy || api.offline || !!api.uncertain}
        onClick={async () => {
          if (day && (await api.submit({ kind: 'clearVacancy', dayId: day.id, vacancyId: item.id })))
            close()
        }}
      >
        {translate('确认清台')}
      </button>
    </Modal>
  )
}
