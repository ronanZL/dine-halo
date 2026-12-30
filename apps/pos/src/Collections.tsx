import { mixedReceipt } from './payments.ts'
import { useRef, useState } from 'react'
import type { State, SplitPlan, Settlement, OrderView } from '@dinehalo/contracts'
import type { Store } from './api.ts'
import { Modal, money, useNav, countText } from './ui.tsx'
import { primaryName } from './preferences.ts'
import { t as translate } from './translate.ts'
import './collections.css'

export function cashValue(v: string) {
  if (!/^\d{1,6}(\.\d{0,2})?$/.test(v)) return -1
  const [a, b = ''] = v.split('.')
  return Number(a) * 100 + Number(b.padEnd(2, '0'))
}
export function cashKeys(total: number) {
  return [
    ...new Set([
      Math.ceil(total / 100) * 100,
      Math.ceil(total / 500) * 500,
      Math.ceil(total / 1000) * 1000,
      2000,
      3000,
      5000,
      10000,
    ]),
  ]
    .filter((v) => v > total && v <= 99999999)
    .sort((a, b) => a - b)
}
export function ChangeSettings({ api }: { api: Store }) {
  const current = api.state?.changeLimit
  const [draft, set] = useState<{ previous: number; value: string }>()
  if (current === undefined) return null
  const amount = cashValue(draft?.value ?? '')
  return (
    <section className="service row">
      <label>
        {translate('大额找零阈值')} $
        <input
          className="finder"
          inputMode="decimal"
          aria-label={translate('大额找零阈值')}
          value={draft?.value ?? money(current).slice(1)}
          onChange={(e) => set({ previous: current, value: e.target.value })}
        />
      </label>
      {draft && draft.previous !== current && (
        <button onClick={() => set(undefined)}>{translate('配置已更新，请重新核对')}</button>
      )}
      <button
        className="secondary"
        disabled={
          !draft ||
          draft.previous !== current ||
          amount <= 0 ||
          (amount === current && !!api.state?.changeConfigured) ||
          api.busy ||
          api.offline ||
          !!api.uncertain
        }
        onClick={async () => {
          if (await api.submit({ kind: 'changeLimit', previous: current, amount })) set(undefined)
        }}
      >
        {translate('保存阈值')}
      </button>
    </section>
  )
}

export function PayDialog({
  api,
  initial,
  close,
  notify,
}: {
  api: Store
  initial: SplitPlan
  close: () => void
  notify: (v: string) => void
}) {
  const state = api.state!
  const plan = state.splits?.find((p) => p.id === initial.id)
  const go = useNav((s) => s.go)
  const day = state.days.find((d) => !d.closed)
  const [picked, set] = useState<string[]>([])
  const [quote, review] = useState('')
  const [cash, fill] = useState('')
  const [checked, check] = useState(false)
  const [last, record] = useState('')
  const bills = plan?.bills ?? []
  const selected = bills.filter((b) => picked.includes(b.id))
  const stale = !plan || (!!picked.length && (picked.length !== selected.length || plan.quote !== quote))
  const due = selected.reduce((n, b) => n + b.total, 0)
  const tendered = cashValue(cash)
  const change = tendered - due
  const large = change >= (state.changeLimit ?? 5000)
  const remaining = bills.reduce((n, b) => n + b.total, 0)
  const receipts = state.settlements?.filter((s) => s.planId === initial.id) ?? []
  const paid = receipts.reduce((n, s) => n + s.paid, 0)
  const orders = state.orders.filter((o) => (plan ?? initial).orderIds.includes(o.id))
  const pending = plan?.pending ?? []
  const firstBlocked = useRef<HTMLSelectElement>(null)
  const blocked = pending.filter(
    (p) =>
      !p.billIds.length || p.billIds.some((id) => picked.includes(id)) || picked.length === bills.length,
  )
  const disabled = api.busy || api.offline || !!api.uncertain
  const locked =
    disabled ||
    !day ||
    stale ||
    !plan?.confirmed ||
    picked.some((id) => api.pendingBills.includes(id)) ||
    !due ||
    change < 0 ||
    !!blocked.length ||
    (large && !checked)
  function choose(ids: string[]) {
    set(ids)
    review(plan?.quote ?? '')
    fill('')
    check(false)
    api.clear()
  }
  async function submit() {
    if (!day || locked || !plan) return
    const result = await api.submit({
      kind: 'payBills',
      dayId: day.id,
      planId: plan.id,
      quote,
      billIds: picked,
      tendered,
      ...(large ? { reviewed: true } : {}),
    })
    if (!result) {
      set([])
      fill('')
      check(false)
      return
    }
    const msg =
      translate('本次净收') + ' ' + money(due) + ' · ' + translate('找零') + ' ' + money(change)
    record(msg)
    choose([])
    if (due === remaining) {
      notify(msg)
      close()
      go('floor')
    }
  }
  return (
    <Modal title={translate('收款工作区')} api={api} close={close}>
      <div className="collection">
        {last && (
          <p role="status" className="online">
            {last}
          </p>
        )}
        {stale && (
          <p role="alert">
            {translate('账单已变化，请重新核对')}{' '}
            {plan && <button onClick={() => choose([])}>{translate('重新核对')}</button>}
          </p>
        )}
        <div className="row">
          <b>{orders.map((o) => o.tableId).join(' / ')}</b>
          {blocked.length > 0 && (
            <button
              className="secondary pending-link"
              onClick={() => {
                firstBlocked.current?.focus({ preventScroll: true })
                firstBlocked.current?.scrollIntoView({ block: 'center' })
              }}
            >
              {translate('核对未送菜品')} ({blocked.length})
            </button>
          )}
          <span>
            {translate('累计实收')} {money(paid)} · {translate('剩余未付')} {money(remaining)}
          </span>
        </div>
        <div className="collect-columns">
          <section>
            {bills.map((b) => {
              const lines = orders.flatMap((o) =>
                o.portions.flatMap((p) => {
                  const amount =
                    b.pieces?.find((x) => x.portionId === p.id) ??
                    (b.portionIds.includes(p.id)
                      ? o.check?.allocations.find((a) => a.portionId === p.id)
                      : null)
                  return amount ? [{ o, p, amount }] : []
                }),
              )
              const title = translate('账单') + ' ' + b.number
              return (
                <article key={b.id}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={title}
                      checked={picked.includes(b.id)}
                      disabled={disabled || stale || !plan?.confirmed || api.pendingBills.includes(b.id)}
                      onChange={(e) =>
                        choose(e.target.checked ? [...picked, b.id] : picked.filter((x) => x !== b.id))
                      }
                    />
                    <b>
                      {title} {b.name}
                    </b>
                    <strong>{money(b.total)}</strong>
                  </label>
                  <details>
                    <summary>
                      {[...new Set(lines.map((l) => l.o.tableId))].join(' / ')} ·{' '}
                      {countText(lines.length, '份')}
                    </summary>
                    {lines.map(({ o, p, amount }) => (
                      <p key={p.id}>
                        {p.originTableId && p.originTableId !== o.tableId ? p.originTableId + ' → ' : ''}
                        {o.tableId} · {primaryName(p)} · {money(amount.total)}
                      </p>
                    ))}
                    <small>
                      {translate('折前')} {money(b.subtotal)} · {translate('优惠')} {money(b.discount)} ·{' '}
                      {translate('税额')} {money(b.tax)}
                    </small>
                  </details>
                </article>
              )
            })}
            {pending.map((item) => {
              const order = orders.find((o) => o.portions.some((p) => p.id === item.portionId))
              const index = order?.portions.findIndex((p) => p.id === item.portionId) ?? -1
              const p = order?.portions[index]
              if (!p) return null
              const label = translate('第 ' + (index + 1) + ' 份付款归属')
              return (
                <label key={p.id} className={blocked.includes(item) ? 'warning' : ''}>
                  {order?.tableId} · {primaryName(p)} · {translate(p.heldAt ? '暂缓' : '未送')}
                  <select
                    ref={item === blocked[0] ? firstBlocked : undefined}
                    aria-label={label}
                    value={item.billIds.length > 1 ? 'all' : (item.billIds[0] ?? '')}
                    disabled={disabled || !day || !plan?.quote}
                    onChange={async (e) => {
                      const value = e.target.value
                      if (
                        day &&
                        plan?.quote &&
                        (await api.submit({
                          kind: 'assignPending',
                          planId: plan.id,
                          dayId: day.id,
                          quote: plan.quote,
                          portionId: p.id,
                          billIds: value === 'all' ? bills.map((b) => b.id) : value ? [value] : [],
                        }))
                      )
                        choose([])
                    }}
                  >
                    <option value="">{translate('待分配')}</option>
                    {bills.map((b) => (
                      <option key={b.id} value={b.id}>
                        {translate('账单')} {b.number}
                      </option>
                    ))}
                    {bills.length > 1 && <option value="all">{translate('共同承担')}</option>}
                  </select>
                </label>
              )
            })}
            {!!blocked.length && <p className="warning">{translate('请核对未送菜品的付款归属')}</p>}
          </section>
          <section>
            <div className="row">
              <b>{translate('本次应收')}</b>
              <h1>{money(due)}</h1>
            </div>
            <label>
              {translate('交入现金')}
              <input
                className="cash"
                aria-label={translate('交入现金')}
                inputMode="decimal"
                value={cash}
                onChange={(e) => {
                  fill(e.target.value)
                  check(false)
                }}
              />
            </label>
            <div className="billing-tools">
              {[due, ...cashKeys(due)].map((v, i) => (
                <button
                  key={v}
                  className="secondary"
                  disabled={!due}
                  onClick={() => {
                    fill(money(v).slice(1))
                    check(false)
                  }}
                >
                  {i ? money(v) : translate('正好')}
                </button>
              ))}
            </div>
            <div className="row">
              <b>{translate('找零')}</b>
              <h2>{change >= 0 ? money(change) : cash ? translate('现金不足') : '—'}</h2>
            </div>
            {large && (
              <label className="warning">
                <input type="checkbox" checked={checked} onChange={(e) => check(e.target.checked)} />
                {translate('已核对大额找零')}
              </label>
            )}
            <p>
              {translate('收款后剩余')} {money(remaining - due)}
            </p>
            {blocked.length > 0 && (
              <p className="warning py-1" role="status">
                {translate(
                  picked.length === bills.length || bills.length === 1
                    ? '未送菜品须先送厨或撤销才能结账'
                    : '请将未送菜品分配给其他账单或返回点餐处理',
                )}
              </p>
            )}
            <button className="primary w-full" disabled={locked} onClick={() => void submit()}>
              {translate('确认收款')}
            </button>
          </section>
        </div>
        <div className="row">
          <button className="secondary" disabled={api.busy} onClick={close}>
            {translate('返回点餐')}
          </button>
          <button
            className="secondary"
            disabled={api.busy}
            onClick={() => {
              close()
              go('floor')
            }}
          >
            {translate('返回桌图')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
export function PaidNotes({ api, order }: { api: Store; order: OrderView }) {
  const [target, set] = useState('')
  const [note, write] = useState('')
  return (
    <>
      {order.portions.map((p, i) =>
        p.status === 'sent' && (order.status === 'paid' || ((p.paid ?? 0) > 0 && p.paid! >= p.total)) ? (
          <div key={p.id}>
            {api.state?.days.some((day) => day.id === order.dayId && !day.closed) && (
              <button
                className="secondary"
                onClick={() => {
                  set(p.id)
                  write('')
                }}
              >
                {translate('内部备注')} · {i + 1} {primaryName(p)}
              </button>
            )}
            {api.state?.paidNotes
              ?.filter((n) => n.portionId === p.id)
              .map((n, k) => (
                <p key={k}>
                  {n.note} · {n.actor} · {n.at}
                </p>
              ))}
          </div>
        ) : null,
      )}
      {target && (
        <Modal title={translate('内部备注')} api={api} close={() => set('')}>
          <label>
            {translate('内部备注')}
            <input
              className="finder"
              maxLength={160}
              value={note}
              onChange={(e) => write(e.target.value)}
            />
          </label>
          <button
            className="primary"
            disabled={!note.trim() || api.busy || api.offline || !!api.uncertain}
            onClick={async () => {
              if (
                await api.submit({
                  kind: 'notePaid',
                  dayId: order.dayId,
                  portionId: target,
                  note: note.trim(),
                })
              )
                set('')
            }}
          >
            {translate('保存备注')}
          </button>
        </Modal>
      )}
    </>
  )
}
export function PaymentTrail({
  state,
  receipt,
  billId,
}: {
  state: State
  receipt: Settlement
  billId?: string
}) {
  return (
    <section className="review break-all">
      <b>
        {translate('收款流水')} {receipt.id}
      </b>
      <p>
        {translate('营业日')} {receipt.dayId} · {receipt.at} · {receipt.actor} · {receipt.terminal}
      </p>
      {receipt.bills
        .filter((b) => !billId || b.id === billId)
        .map((b) => (
          <div className="py-2" key={b.id}>
            <b>
              {translate('账单')} {b.number} {b.name} · {translate('应收')} {money(b.total)}
            </b>
            {b.lines.map((l) => {
              const order = state.orders.find((o) => o.id === l.orderId)
              const p = order?.portions.find((q) => q.id === l.portionId)
              return (
                <div key={l.portionId}>
                  <p>
                    {translate('原桌')} {l.origin} → {translate('收款桌台')} {l.tableId} ·{' '}
                    {p && primaryName(p)} · {money(l.total)}
                  </p>
                  <small>
                    {translate('订单')} {l.orderId} · {translate('份号')} {l.portionId}
                  </small>
                  <p>
                    {translate('折前')} {money(l.subtotal)} · {translate('优惠')} {money(l.discount)} ·{' '}
                    {translate('税额')} {money(l.tax)}
                  </p>
                </div>
              )
            })}
          </div>
        ))}
      {!mixedReceipt(state, receipt.id) && (
        <b>
          {translate('交入现金')} {money(receipt.tendered)} · {translate('找零')} {money(receipt.change)}{' '}
          · {translate('净收')} {money(receipt.paid)}
        </b>
      )}
    </section>
  )
}
export function forOrder(state: State, order: OrderView) {
  return (
    state.settlements?.filter((s) => s.bills.some((b) => b.lines.some((l) => l.orderId === order.id))) ??
    []
  )
}
