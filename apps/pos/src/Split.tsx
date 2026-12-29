import { useState, type DragEvent } from 'react'
import type { OrderView, State, SplitPlan } from '@dinehalo/contracts'
import { type ShareRule, type SharePiece, allocateShares } from '@dinehalo/pricing'
import { SharePanel, shareMethods } from './SharePanel.tsx'
import type { Store } from './api.ts'
import { t as translate } from './translate.ts'
import { money, Modal } from './ui.tsx'
import { primaryName } from './preferences.ts'
import { seatLabel } from './PortionEditor.tsx'
import './split.css'

export function SplitSettings({ api }: { api: Store }) {
  const mode = api.state?.splitMode
  const [change, set] = useState<{ previous: 'seat' | 'table'; mode: 'seat' | 'table' }>()
  if (!mode) return null
  const stale = change && mode !== change.previous
  return (
    <section className="service row">
      <label>
        {translate('默认账单')}
        <select
          value={change?.mode ?? mode}
          aria-label={translate('默认账单')}
          onChange={(e) => set({ previous: mode, mode: e.target.value as 'seat' | 'table' })}
        >
          <option value="table">{translate('整桌一账')}</option>
          <option value="seat">{translate('按座生成')}</option>
        </select>
      </label>
      {stale && (
        <button className="warning" onClick={() => set(undefined)}>
          {translate('配置已更新，请重新核对')}
        </button>
      )}
      <button
        className="secondary"
        disabled={!change || change.mode === mode || stale || api.busy || api.offline || !!api.uncertain}
        onClick={async () => {
          if (change && (await api.submit({ kind: 'splitMode', ...change }))) set(undefined)
        }}
      >
        {translate('保存默认账单')}
      </button>
    </section>
  )
}

export function splitStatus(plan: SplitPlan | undefined) {
  return !plan
    ? ''
    : !plan.confirmed
      ? '分账未完成'
      : plan.orderIds.length > 1
        ? '跨桌合账'
        : '分账已确认'
}
export type Bill = { id?: string; number: number; name: string; portionIds: string[] }
type Draft = { orderIds: string[]; bills: Bill[]; rules: ShareRule[] }
export function planFor(state: State, id: string) {
  return state.splits?.find((p) => p.orderIds.includes(id))
}
function initial(state: State, order: OrderView): Draft {
  const plan = planFor(state, order.id)
  if (plan)
    return {
      orderIds: plan.orderIds,
      rules: plan.rules ?? [],
      bills: plan.bills.map(({ id, name, number, portionIds }) => ({ id, name, number, portionIds })),
    }
  return {
    orderIds: [order.id],
    rules: [],
    bills: [
      {
        number: 1,
        name: '',
        portionIds: order.check?.allocations.map((a) => a.portionId) ?? [],
      },
    ],
  }
}
function nextNumber(bills: Bill[]) {
  return Math.max(0, ...bills.map((b) => b.number)) + 1
}
function sourceRows(state: State, ids: string[]) {
  return ids.flatMap((id) => {
    const order = state.orders.find((o) => o.id === id)!
    const source = state.dining?.sessions.find((s) => s.orderId === id)?.sourceTableId ?? order.tableId
    return order.portions.flatMap((p, i) => {
      const amount = order.check?.allocations.find((a) => a.portionId === p.id)
      const table = p.originTableId ?? source
      const seat = table + ' ' + translate(seatLabel(p.seatNo))
      return p.status === 'sent' && amount
        ? [
            {
              p,
              amount,
              order,
              seat,
              table,
              location:
                source !== order.tableId
                  ? translate('当前') + ' ' + order.tableId + ' · ' + translate('原单') + ' '
                  : table !== order.tableId
                    ? translate('当前') + ' '
                    : '',
              number: i + 1,
              label: source + ' ' + translate('第') + ' ' + (i + 1) + ' ' + translate('份'),
            },
          ]
        : []
    })
  })
}
export type Row = ReturnType<typeof sourceRows>[number]
function Sum({ rows }: { rows: Row[] }) {
  const total = rows.reduce((n, r) => n + r.amount.total, 0)
  return (
    <div className="split-money">
      <small>
        {translate('折前')} {money(rows.reduce((n, r) => n + r.amount.subtotal, 0))} ·{' '}
        {translate('优惠')} {money(rows.reduce((n, r) => n + (r.amount.discount ?? 0), 0))} ·{' '}
        {translate('税额')} {money(rows.reduce((n, r) => n + r.amount.tax, 0))}
      </small>
      <b>
        {translate('应收')} {money(total)} · {translate('已收')} {money(0)} · {translate('余额')}{' '}
        {money(total)}
      </b>
    </div>
  )
}

export function SplitWorkspace({
  api,
  order,
  close,
}: {
  api: Store
  order: OrderView
  close: () => void
}) {
  const [state] = useState(api.state!)
  const [original] = useState(() => initial(state, order))
  const [past, setPast] = useState<Draft[]>([])
  const [draft, setDraft] = useState(original)
  const [future, setFuture] = useState<Draft[]>([])
  const [selected, select] = useState<string[]>([])
  const [joining, join] = useState(false)
  const [extra, setExtra] = useState<string[]>([])
  const [sharing, showShare] = useState(false)
  const [reverse, sort] = useState(false)
  const [notice, warn] = useState('')
  const { orderIds, bills, rules } = draft
  const targets = orderIds.map((orderId) => ({
    orderId,
    version: state.orders.find((o) => o.id === orderId)!.version,
  }))
  const stale = targets.some(
    (t) =>
      !api.state?.orders.some(
        (o) => o.id === t.orderId && o.version === t.version && o.check?.status === 'open',
      ),
  )
  const locked =
    api.busy ||
    api.offline ||
    !!api.uncertain ||
    stale ||
    orderIds.some((id) => api.pendingOrders.includes(id))
  const rows = sourceRows(state, orderIds)
  const assigned = new Map(bills.flatMap((b) => b.portionIds.map((id) => [id, b] as const)))
  const shared = new Map(rules.flatMap((rule) => rule.portionIds.map((id) => [id, rule] as const)))
  let pieces: SharePiece[] = []
  let failed = false
  try {
    pieces = rules.flatMap(
      (rule) =>
        allocateShares(
          rule.portionIds.map((id) => rows.find((r) => r.p.id === id)!.amount),
          rule,
        ).pieces,
    )
  } catch {
    failed = true
  }
  const unassigned = rows.filter((r) => !assigned.has(r.p.id) && !shared.has(r.p.id))
  const pending = unassigned.reduce((n, r) => n + r.amount.total, 0)
  const total = rows.reduce((n, r) => n + r.amount.total, 0)
  const candidates = state.orders.filter(
    (o) =>
      o.tableId &&
      o.dayId === order.dayId &&
      o.check?.status === 'open' &&
      !api.pendingOrders.includes(o.id) &&
      !orderIds.includes(o.id) &&
      o.portions.some((p) => p.status === 'sent'),
  )
  const invalid = failed || bills.some((b) => b.name.trim().length > 40)
  const billLines = bills.map((b, i) => {
    const portions = pieces.filter((p) => p.bill === i)
    return rows.flatMap((r) => {
      const piece = portions.find((p) => p.portionId === r.p.id)
      if (piece) return [{ ...r, amount: { ...piece, portionId: r.p.id } }]
      return b.portionIds.includes(r.p.id) ? [r] : []
    })
  })
  const payable = billLines.map((lines) => lines.some((line) => line.amount.total > 0))
  const complete = rows.length > 0 && !unassigned.length && payable.every(Boolean)
  function edit(next: Bill[], ids = orderIds, keep = false, nextRules = rules) {
    warn('')
    setPast([...past, draft])
    setDraft({ bills: next, orderIds: ids, rules: nextRules })
    setFuture([])
    if (!keep) select([])
  }
  function toggle(ids: string[]) {
    select(
      ids.every((id) => selected.includes(id))
        ? selected.filter((id) => !ids.includes(id))
        : [...new Set([...selected, ...ids])],
    )
  }
  function regroup(key: (r: Row) => string) {
    const groups = [...Map.groupBy(rows, key).values()]
    edit(
      groups.map((group, i) => ({
        ...(bills[i] ?? { name: '', number: nextNumber(bills) + i - bills.length }),
        portionIds: group.map((r) => r.p.id),
      })),
      orderIds,
      false,
      [],
    )
  }
  function move(destination: Bill | null, ids = selected) {
    if (!ids.length) return
    const touched = rules.filter((rule) => rule.portionIds.some((id) => ids.includes(id)))
    if (touched.some((rule) => rule.portionIds.some((id) => !ids.includes(id)))) {
      warn('请选齐同一分摊的所有菜品')
      return
    }
    edit(
      bills.map((b) => ({
        ...b,
        portionIds: [
          ...b.portionIds.filter((id) => !ids.includes(id)),
          ...(destination === b ? ids : []),
        ],
      })),
      orderIds,
      false,
      rules.filter((r) => !touched.includes(r)),
    )
  }
  function remove(i: number) {
    const adjust = (n: number) => (n > i ? n - 1 : n)
    const nextRules = rules.map((r) => ({
      ...r,
      targets: r.targets.map((t) => ({ ...t, bill: adjust(t.bill) })),
      ...(r.extras ? { extras: r.extras.map(adjust) } : {}),
    }))
    edit(
      bills.filter((_, k) => k !== i),
      orderIds,
      false,
      nextRules,
    )
  }
  function drop(e: DragEvent, b: Bill | null) {
    e.preventDefault()
    const id = e.dataTransfer.getData('application/x-dinehalo-portion')
    if (rows.some((r) => r.p.id === id)) move(b, selected.includes(id) ? selected : [id])
  }
  function combine() {
    const ids = [...orderIds]
    const next = [...bills]
    const combined = [...rules]
    for (const o of candidates.filter((c) => extra.includes(c.id))) {
      if (ids.includes(o.id)) continue
      const linked = initial(state, o)
      const offset = next.length
      combined.push(
        ...linked.rules.map((r) => ({
          ...r,
          targets: r.targets.map((t) => ({ ...t, bill: t.bill + offset })),
          ...(r.extras ? { extras: r.extras.map((i) => i + offset) } : {}),
        })),
      )
      ids.push(...linked.orderIds)
      next.push(...linked.bills)
    }
    const reserved = new Set(next.filter((b) => b.id).map((b) => b.number))
    let n = 0
    edit(
      next.map((b) => {
        if (b.id) return b
        n++
        while (reserved.has(n)) n++
        return { ...b, number: n }
      }),
      ids,
      false,
      combined,
    )
    join(false)
    setExtra([])
  }
  async function save(confirm: boolean) {
    if (locked || invalid || (confirm && !complete)) return
    if (
      await api.submit({
        kind: 'saveSplit',
        dayId: order.dayId,
        targets,
        ...(rules.length ? { rules } : {}),
        bills: bills.map(({ id, name, portionIds }) => ({
          ...(id ? { id } : {}),
          name: name.trim(),
          portionIds,
        })),
        confirm,
      })
    )
      close()
  }
  async function reset() {
    if (locked) return
    if (original.orderIds.length !== orderIds.length || !planFor(state, order.id)) {
      edit(original.bills, original.orderIds, false, original.rules)
      return
    }
    if (await api.submit({ kind: 'resetSplit', dayId: order.dayId, targets })) close()
  }
  if (sharing)
    return (
      <Modal title={translate('均分与分摊')} api={api} close={() => showShare(false)}>
        <SharePanel
          state={state}
          locked={locked}
          stale={stale}
          rows={rows}
          bills={bills}
          selected={selected}
          rules={rules}
          orderIds={orderIds}
          cancel={() => showShare(false)}
          apply={(next, nextRules) => {
            edit(next, orderIds, false, nextRules)
            showShare(false)
          }}
        />
      </Modal>
    )
  return (
    <Modal title={translate('分账工作区')} api={api} close={close}>
      <div className="billing">
        <div className="billing-tools">
          <button
            className="primary"
            disabled={locked || joining || !rows.length}
            onClick={() => showShare(true)}
          >
            {translate('均分与分摊')}
          </button>
          <button onClick={() => regroup((r) => r.order.id + '-' + r.seat)}>
            {translate('按座分账')}
          </button>
          <button onClick={() => regroup((r) => r.p.productId ?? r.p.code)}>
            {translate('按菜分账')}
          </button>
          <button onClick={() => regroup((r) => r.p.id)}>{translate('按份分账')}</button>
          <button onClick={() => regroup(() => '*')}>{translate('合为一账')}</button>
          <button
            onClick={() =>
              edit([...bills, { name: '', number: nextNumber(bills), portionIds: [] }], orderIds, true)
            }
          >
            {translate('新增账单')}
          </button>
          <button
            disabled={!candidates.length && !joining}
            aria-pressed={joining}
            onClick={() => {
              setExtra([])
              join(!joining)
            }}
          >
            {translate('跨桌合账')}
          </button>
          {orderIds.length > 1 && (
            <button disabled={locked} onClick={() => void reset()}>
              {translate('解除合账')}
            </button>
          )}
          {orderIds.length > 1 && (
            <button onClick={() => regroup((r) => r.order.id)}>{translate('按原单分回')}</button>
          )}
          <button
            disabled={!past.length}
            onClick={() => {
              setFuture([draft, ...future])
              setDraft(past.at(-1)!)
              warn('')
              setPast(past.slice(0, -1))
              select([])
            }}
          >
            {translate('撤销')}
          </button>
          <button
            disabled={!future.length}
            onClick={() => {
              setPast([...past, draft])
              setDraft(future[0]!)
              warn('')
              setFuture(future.slice(1))
              select([])
            }}
          >
            {translate('重做')}
          </button>
          <button disabled={locked} onClick={() => void reset()}>
            {translate('重置')}
          </button>
          <button aria-pressed={reverse} onClick={() => sort(!reverse)}>
            {translate('反向排序')}
          </button>
        </div>
        {orderIds.length > 1 && (
          <b className="warning">
            {translate('关联原单')} ·{' '}
            {orderIds
              .map((id) => {
                const o = state.orders.find((o) => o.id === id)!
                const source = state.dining?.sessions.find((s) => s.orderId === id)?.sourceTableId
                return (
                  (source && source !== o.tableId ? source + ' → ' : '') +
                  o.tableId +
                  ' #' +
                  o.id.slice(0, 8) +
                  ' ' +
                  money(o.check!.due)
                )
              })
              .join(' / ')}
          </b>
        )}
        {joining && (
          <div className="billing-tools join-checks">
            {candidates.map((o) => {
              const session = state.dining?.sessions.find((s) => s.orderId === o.id)
              const table = session?.groupId ? session.sourceTableId : o.tableId!
              const ids = planFor(state, o.id)?.orderIds ?? [o.id]
              return (
                <label key={o.id}>
                  <input
                    type="checkbox"
                    aria-label={table}
                    checked={extra.includes(o.id)}
                    onChange={(e) =>
                      setExtra(
                        e.target.checked ? [...extra, ...ids] : extra.filter((id) => !ids.includes(id)),
                      )
                    }
                  />
                  {table} · {money(o.check!.due)}
                </label>
              )
            })}
            <button disabled={!extra.length} onClick={combine}>
              {translate('加入合账')}
            </button>
          </div>
        )}
        {stale && <p role="alert">{translate('订单已更新，请关闭后重新核对。')}</p>}
        {(failed || notice) && (
          <p role="alert">{translate(failed ? '分摊已失效，请重置后核对' : notice)}</p>
        )}
        {state.settlements?.some((s) =>
          s.bills.some((b) => b.lines.some((l) => orderIds.includes(l.orderId))),
        ) && (
          <details>
            <summary>{translate('已付锁定')}</summary>
            {state.settlements.flatMap((s) =>
              s.bills
                .filter((b) => b.lines.some((l) => orderIds.includes(l.orderId)))
                .map((b) => (
                  <p key={b.id}>
                    {translate('账单')} {b.number} {b.name} · {money(b.total)} · {s.id}
                  </p>
                )),
            )}
          </details>
        )}
        <div className="billing-columns">
          <section>
            <div className="row">
              <h3>
                {translate('已送菜品')} · {rows.length}
              </h3>
              <button
                disabled={!selected.length}
                onClick={() => move(null)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => drop(e, null)}
              >
                {translate('移至待分配')}
              </button>
            </div>
            {Array.from(
              Map.groupBy(rows, (r) => r.order.id + '-' + r.seat),
              ([key, group]) => (
                <div key={key} className="billing-source">
                  <button
                    aria-label={translate('选择') + ' ' + group[0]!.seat}
                    aria-pressed={group.every((r) => selected.includes(r.p.id))}
                    onClick={() => toggle(group.map((r) => r.p.id))}
                  >
                    {translate('原桌')} {group[0]!.seat}
                  </button>
                  {group.map(({ p, label, number, amount, location }) => {
                    const bill = assigned.get(p.id)
                    return (
                      <label
                        key={p.id}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData('application/x-dinehalo-portion', p.id)
                          e.dataTransfer.effectAllowed = 'move'
                        }}
                      >
                        <input
                          type="checkbox"
                          aria-label={label}
                          checked={selected.includes(p.id)}
                          onChange={() => toggle([p.id])}
                        />
                        <span>
                          <b>
                            {number} · {primaryName(p)}
                          </b>
                          <small>{p.choices.map(primaryName).join(' / ')}</small>
                          <small>
                            {location}
                            {label} · {p.id.slice(0, 8)}
                          </small>
                        </span>
                        <span>
                          {money(amount.total)}
                          <small className={!bill && !shared.has(p.id) ? 'warning' : ''}>
                            {shared.has(p.id)
                              ? translate(shareMethods[shared.get(p.id)!.method])
                              : bill
                                ? bill.name || translate('账单') + ' ' + bill.number
                                : translate('待分配')}
                          </small>
                        </span>
                      </label>
                    )
                  })}
                </div>
              ),
            )}
          </section>
          <section>
            {(reverse ? [...bills].reverse() : bills).map((b) => {
              const i = bills.indexOf(b)
              const lines = billLines[i]!
              const targetRules = rules.filter((r) => r.targets.some((t) => t.bill === i))
              const title = translate('账单') + ' ' + b.number
              return (
                <article
                  key={b.number}
                  aria-label={title}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => drop(e, b)}
                >
                  <div className="billing-tools">
                    <b>{title}</b>
                    <input
                      aria-label={title + ' ' + translate('名称')}
                      type="text"
                      value={b.name}
                      placeholder={translate('自定义名称')}
                      maxLength={40}
                      onChange={(e) =>
                        edit(
                          bills.map((v) => (v === b ? { ...b, name: e.target.value } : v)),
                          orderIds,
                          true,
                        )
                      }
                    />
                    <button
                      className="primary"
                      aria-label={translate('移入') + title}
                      disabled={!selected.length}
                      onClick={() => move(b)}
                    >
                      {translate('移入')}
                    </button>
                    <button
                      aria-label={translate('选择') + title}
                      disabled={!lines.length}
                      onClick={() => toggle(lines.map((r) => r.p.id))}
                    >
                      {translate('选择整账')}
                    </button>
                    <button
                      aria-label={translate('删除') + title}
                      disabled={!!lines.length || !!targetRules.length}
                      onClick={() => remove(i)}
                    >
                      {translate('删除')}
                    </button>
                  </div>
                  {targetRules.map((r) => {
                    const target = r.targets.find((t) => t.bill === i)!
                    const extra = r.extras?.filter((n) => n === i).length ?? 0
                    return (
                      <small key={r.portionIds[0]}>
                        {translate(shareMethods[r.method])}{' '}
                        {target.value !== undefined &&
                          (r.method === 'percent'
                            ? target.value / 100 + '%'
                            : r.method === 'amounts' || r.method === 'remainder'
                              ? money(target.value)
                              : r.method === 'weights'
                                ? target.value
                                : translate('人数') + ' ' + target.value)}{' '}
                        {target.seats?.join(' / ')}{' '}
                        {extra > 0 && (
                          <b className="warning">
                            {translate('尾差')} +{extra}¢
                          </b>
                        )}
                      </small>
                    )
                  })}
                  {lines.map(({ p, label, amount, table, location }) => (
                    <p key={p.id} className="row">
                      <span>
                        {location && translate('原桌') + ' ' + table + ' · '}
                        {location}
                        {label} · {primaryName(p)} {p.choices.map(primaryName).join(' / ')}
                      </span>
                      <b>
                        {shared.has(p.id) && translate('承担') + ' '}
                        {money(amount.total)}
                      </b>
                    </p>
                  ))}
                  <Sum rows={lines} />
                  {!lines.length && (
                    <small className="warning">{translate('请移入菜品或删除空账')}</small>
                  )}
                  {!!lines.length && !payable[i] && (
                    <p className="warning">{translate('请将零元账单合入有应收的账单')}</p>
                  )}
                </article>
              )
            })}
          </section>
        </div>
        <footer className="billing-tools">
          <strong>
            {translate('已分配')} {money(total - pending)} · {translate('待分配')} {money(pending)} ·{' '}
            {translate('应收')} {money(total)}
          </strong>
          <span>
            {translate('已选')} {selected.length}
          </span>
          <button disabled={api.busy} onClick={close}>
            {translate('取消')}
          </button>
          <button disabled={locked || invalid || joining} onClick={() => void save(false)}>
            {translate('保存进度')}
          </button>
          <button
            className="primary"
            disabled={locked || invalid || joining || !complete}
            onClick={() => void save(true)}
          >
            {translate('确认分账')}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
