import { PaymentSummary, Operation } from './Payments.tsx'
import { closingIssues, mixedReceipt, signed } from './payments.ts'
import { useState, type ReactNode } from 'react'
import type { DayMetrics, Day, OrderView, State } from '@dinehalo/contracts'
import { PaymentTrail } from './Collections.tsx'
import { waitingSessions } from './Groups.tsx'
import { dishName, usePreferences } from './preferences.ts'
import { t as translate } from './translate.ts'
import { activeOrder, labels, money, Modal, orderLabel, time, useNav } from './ui.tsx'
import type { Store } from './api.ts'

function Blocker({ order, state }: { order: OrderView; state: State }) {
  const go = useNav((s) => s.go)
  const split = state.splits?.find((p) => p.orderIds.includes(order.id))
  const sources = split?.orderIds.map((id) => state.orders.find((o) => o.id === id)?.tableId).join(' / ')
  return (
    <section className="review my-3 break-all">
      <button className="secondary" onClick={() => go('floor', order.id)}>
        {translate('处理')} {translate(orderLabel(order))} · {money(order.total)}
      </button>
      <small className="block">
        {translate('订单')} {order.id}
      </small>
      {!order.check && !order.unsentCount && (
        <p>{translate(order.portions.length ? '未送全撤' : order.tableId ? '空桌' : '空单')}</p>
      )}
      {order.check && (
        <p>
          {translate('未付')} {money(order.check.due)} · {translate('账单')} {order.check.id}
        </p>
      )}
      {order.portions.map(
        (p, i) =>
          p.status === 'unsent' && (
            <p key={p.id}>
              {translate(p.heldAt ? '暂缓' : '未送')} · {translate('第')} {i + 1} {translate('份')} ·{' '}
              {dishName(p)}
            </p>
          ),
      )}
      {split && (
        <p className="warning">
          {split.orderIds.length > 1 && (
            <>
              {translate('跨桌未结')} {sources} ·{' '}
            </>
          )}
          {translate(split.confirmed ? '待收款' : '分账未完成')} ·{' '}
          {split.bills.map((b) => b.name + ' ' + money(b.total)).join(' / ')}
        </p>
      )}
    </section>
  )
}

type PendingReceipt = NonNullable<NonNullable<State['closing']>['pending']>[number]
function VerifyReceipt({ item, api, dayId }: { item: PendingReceipt; api: Store; dayId: string }) {
  const [checked, setChecked] = useState(false)
  const local = api.pendingCashCommands.includes(item.commandId)
  const disabled = api.busy || api.offline || !!api.uncertain
  return (
    <section className="review my-3 break-all">
      <b className="warning">
        {translate('收款待核实')} · {translate('原终端')} {item.terminal}
      </b>
      <p>
        {translate('收款流水')} {item.paymentId} · {translate('实收')} {money(item.paid)}
      </p>
      <small>
        {translate('命令')} {item.commandId}
      </small>
      <p>{translate(api.station ? '请先在原终端核对原结果' : '请在原终端重试原命令')}</p>
      {!local && (
        <>
          <p>{translate('无法重试时请人工核实')}</p>
          <label className="flex items-center gap-3 py-3 cursor-pointer">
            <input
              className="size-6 accent-teal-700"
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={(e) => setChecked(e.target.checked)}
            />
            {translate('已核对收款流水与实收现金')}
          </label>
          <button
            className="secondary"
            disabled={disabled || !checked}
            onClick={() => void api.submit({ kind: 'confirmCash', dayId, paymentId: item.paymentId })}
          >
            {translate('核对现金回执')}
          </button>
        </>
      )}
    </section>
  )
}

export function Closing({
  state,
  api,
  active,
  carry,
  clearAction,
  close,
}: {
  state: State
  api: Store
  active: Day
  carry: OrderView[]
  clearAction: ReactNode
  close: () => void
}) {
  const [revision, preview] = useState(state.closing?.revision)
  const [reviewed, review] = useState(false)
  const [reviewedToken, setReviewedToken] = useState<string>()
  const kitchen = state.closing?.kitchen
  const { language } = usePreferences()
  const label = (zh: string, en: string) => (language === 'en' ? en : translate(zh))
  const statusNames = new Map([
    ['pending', label('待发', 'Pending')],
    ['sending', label('发送中', 'Sending')],
    ['unsent', label('未发', 'Unsent')],
    ['unknown', label('结果待查', 'Unknown')],
    ['expired', label('已过期', 'Expired')],
    ['stopped', label('已停发', 'Stopped')],
    ['acknowledged', label('已确认待处理', 'Awaiting action')],
    ['unacknowledged', label('未确认', 'Unacknowledged')],
  ])
  const stale = revision !== state.closing?.revision
  const open = state.orders.filter((o) => o.dayId === active.id && activeOrder(o))
  const waiting = waitingSessions(state)
  const vacancies = state.vacancies ?? []
  const pending = waiting.length + vacancies.length > 0
  const unknown = api.uncertain ?? api.pendingCash
  const receipts = state.closing?.pending ?? []
  const issues = closingIssues(state.m7?.ops ?? [])
  const blocked =
    issues.length > 0 || !!unknown || api.busy || api.offline || open.length > 0 || receipts.length > 0
  const paid = state.orders
    .filter((o) => o.dayId === active.id)
    .reduce((sum, o) => sum + (o.payment?.paid ?? 0) + (o.splitPaid ?? 0), 0)
  return (
    <Modal title={translate('确认日结')} close={close} api={api}>
      <small>
        {translate('营业日')} {active.id}
      </small>
      <p className="py-3">
        {translate('净收')} {signed(state.m7?.totals.net ?? paid)} · {translate('未结')} {open.length}{' '}
        {translate('单')}
      </p>
      {state.m7 && <PaymentSummary totals={state.m7.totals} simulation={state.m7.simulation} />}
      {issues.map((op) => (
        <Operation key={op.id} state={state} op={op} api={api} />
      ))}
      {stale && (
        <div className="row warning" role="alert">
          {translate('营业数据已更新，请重新核对')}
          <button
            className="secondary"
            disabled={api.busy || api.offline}
            onClick={() => {
              api.clear()
              preview(state.closing?.revision)
              review(false)
              setReviewedToken(undefined)
            }}
          >
            {translate('重新核对')}
          </button>
        </div>
      )}
      {receipts.map((item) => (
        <VerifyReceipt key={item.paymentId} item={item} api={api} dayId={active.id} />
      ))}
      {unknown && !receipts.some((item) => item.commandId === unknown.commandId) && (
        <div className="review my-3 break-all">
          <b>
            {translate(
              unknown.kind === 'cash' || unknown.kind === 'payBills' ? '收款待核实' : '请先核对未决操作',
            )}
          </b>{' '}
          · {translate('命令')} {unknown.commandId}
          {api.pendingBills.length > 0 && (
            <p>
              {translate('账单')} {api.pendingBills.join(' / ')}
            </p>
          )}
        </div>
      )}
      {open.map((order) => (
        <Blocker key={order.id} order={order} state={state} />
      ))}
      {!!carry.length && (
        <p className="warning">
          {translate('已付未取')} {translate(carry.map(orderLabel).join('、'))} ·{' '}
          {translate('确认日结后保留在取餐台，交付时无需再收款。')}
        </p>
      )}
      {clearAction}
      {kitchen && (
        <section className="review my-3 break-all">
          <h3>{label('厨房跨日核对', 'Kitchen carryover')}</h3>
          {(
            [
              [label('打印待处理', 'Print jobs'), kitchen.printing],
              [label('改退提醒', 'Changes and voids'), kitchen.notices],
              [label('升级前待核实', 'Pre-upgrade tasks'), kitchen.legacy],
            ] as const
          ).map(
            ([name, items]) =>
              items.length > 0 && (
                <details key={name} open>
                  <summary className="cursor-pointer py-3 font-bold">
                    {name} · {items.length}
                  </summary>
                  <ul className="max-h-44 overflow-auto">
                    {items.map((item, i) => {
                      const [state, ...details] = item.split(' · ')
                      return (
                        <li className="py-1" key={i}>
                          {[statusNames.get(state!) ?? state, ...details].join(' · ')}
                        </li>
                      )
                    })}
                  </ul>
                </details>
              ),
          )}
          <p>
            {label(
              '跨日后继续处理，旧票不自动补发。',
              'Open items carry forward. Old tickets will not print automatically.',
            )}
          </p>
          <label className="flex items-center gap-3 py-4 cursor-pointer">
            <input
              type="checkbox"
              className="size-6 accent-teal-700"
              checked={!stale && reviewedToken === kitchen.token}
              disabled={blocked || stale}
              onChange={(event) => setReviewedToken(event.target.checked ? kitchen.token : undefined)}
            />
            {label(
              '已核对厨房待办，确认跨日',
              'I reviewed the outstanding kitchen items and confirm carryover',
            )}
          </label>
        </section>
      )}
      {pending && !open.length && revision !== undefined && (
        <label className="flex items-center gap-3 py-4 cursor-pointer">
          <input
            className="size-6 accent-teal-700"
            type="checkbox"
            checked={reviewed && !stale}
            disabled={blocked || stale}
            onChange={(e) => review(e.target.checked)}
          />
          {translate('已核对全部待清台桌，确认顾客已离店')}
        </label>
      )}
      <p className="py-4">
        {translate(
          open.length
            ? '仍有未结订单，请先处理。'
            : pending && (!reviewed || stale)
              ? '清台后才可日结'
              : pending
                ? '确认后将清台并封存本批次报表。'
                : '日结将封存本批次报表，已结数据无法修改。',
        )}
      </p>
      <button
        className="primary w-full"
        disabled={
          blocked ||
          stale ||
          (!!kitchen && reviewedToken !== kitchen.token) ||
          (pending && (!reviewed || revision === undefined))
        }
        onClick={() =>
          void api.submit({
            kind: 'closeDay',
            dayId: active.id,
            ...(revision !== undefined ? { revision } : {}),
            ...(carry.length ? { carry: carry.map((o) => o.id) } : {}),
            ...(kitchen ? { kitchenReview: kitchen.token } : {}),
            ...(waiting.length
              ? { clear: waiting.map(({ sessionId, version }) => ({ sessionId, version })) }
              : {}),
            ...(vacancies.length ? { vacancies: vacancies.map((v) => v.id) } : {}),
          })
        }
      >
        {translate('确认日结')}
      </button>
    </Modal>
  )
}

export function ExternalPayment({ value }: { value: { source: 'web' | 'platform'; amount: number } }) {
  const { language } = usePreferences()
  return (
    <b>
      {value.source === 'web'
        ? language === 'en'
          ? 'Simulated online prepayment'
          : '模拟网页预付'
        : language === 'en'
          ? 'Paid on platform'
          : '平台已付'}{' '}
      · {money(value.amount)}
    </b>
  )
}
export function BatchReport({
  metrics: m,
  state,
  zone,
}: {
  metrics: DayMetrics
  state: State
  zone: string
}) {
  const [expanded, expand] = useState(false)
  const orders = new Set(m.orderIds)
  const payments = new Set(m.paymentIds)
  return (
    <>
      <div className="mt-5 grid grid-cols-4 gap-4">
        {Object.entries({
          堂食客流: m.guests,
          未知人数会话: m.unknownGuests,
          堂食净销售: money(m.diningSales),
          人均消费: m.perGuest === null ? '—' : money(m.perGuest),
          会话数: m.sessions,
          开桌: m.opens,
          转桌: m.moves,
          合桌: m.merges,
          解除合桌: m.unmerges,
          已结账单: m.checks,
          拆账次数: m.splits,
          合账次数: m.joins,
          ...(state.orders.some((o) => o.payment?.external && payments.has(o.payment.id)) ||
          state.m7?.ops.some((o) => !o.legacy && payments.has(o.id))
            ? { 收款笔数: m.payments }
            : { 现金笔数: m.payments }),
          退菜份数: m.returns,
          退菜金额: money(m.returnAmount),
          优惠调整: m.adjustments,
          撤销订单: m.cancelled,
          撤销空桌: m.emptyVoids,
          未送全撤: m.unsentVoids,
          已送全退: m.sentVoids,
        }).map(([title, value]) => (
          <div key={title} className="text-lg font-semibold">
            <small className="block font-normal">{translate(title)}</small>
            {value}
          </div>
        ))}
      </div>
      <details className="mt-4 break-all" onToggle={(e) => expand(e.currentTarget.open)}>
        <summary className="py-3 cursor-pointer font-bold">{translate('批次明细')}</summary>
        {expanded && (
          <>
            <h3>{translate('原单与份')}</h3>
            {state.orders
              .filter((o) => orders.has(o.id))
              .map((o) => (
                <section key={o.id} className="review my-2">
                  <b>
                    {translate(orderLabel(o))} ·{' '}
                    {translate(o.status === 'cancelled' ? '已撤销' : '已结')} · {o.id}
                  </b>
                  {o.check && (
                    <p>
                      {translate('账单')} {o.check.id}
                    </p>
                  )}
                  {o.portions.map((p) => (
                    <div key={p.id} className="mt-2">
                      {p.originTableId} {p.seatNo && '#' + p.seatNo} · {dishName(p)} ·{' '}
                      {p.status === 'cancelled' && translate('已撤销')} {money(p.total)}
                      <small className="block">
                        {translate('份号')} {p.id} · {translate('折前')} {money(p.subtotal)} ·{' '}
                        {translate('优惠')} {money(p.discount ?? 0)} · {translate('税额')} {money(p.tax)}
                      </small>
                    </div>
                  ))}
                </section>
              ))}
            <h3>{translate('收款记录')}</h3>
            {state.orders.map(
              ({ payment: p, id }) =>
                p &&
                !mixedReceipt(state, p.id) &&
                payments.has(p.id) && (
                  <section key={p.id} className="review my-2">
                    <b>
                      {translate('收款流水')} {p.id}
                    </b>
                    <p>
                      {p.at} · {p.collectedBy} · {translate('订单')} {id}
                    </p>
                    {p.allocations.map((a) => (
                      <p key={a.checkId}>
                        {translate('账单')} {a.checkId} · {money(a.amount)}
                      </p>
                    ))}
                    <p>
                      {p.external ? (
                        <ExternalPayment value={p.external} />
                      ) : (
                        <>
                          {translate('交入现金')} {money(p.tendered)} · {translate('找零')}{' '}
                          {money(p.change)} · {translate('净收')} {money(p.paid)}
                        </>
                      )}
                    </p>
                  </section>
                ),
            )}
            {state.settlements
              ?.filter((s) => payments.has(s.id))
              .map((receipt) => (
                <PaymentTrail key={receipt.id} receipt={receipt} state={state} />
              ))}
            {!!m.events.length && <h3>{translate('操作记录')}</h3>}
            {m.events.map((e, i) => (
              <div className="review my-2" key={i}>
                <b>
                  {translate(
                    Object.hasOwn(labels, e.kind) ? labels[e.kind as keyof typeof labels] : e.kind,
                  )}
                </b>{' '}
                · {time(e.at, zone)} · {e.actor} · {e.terminal}
                <p>{translate(e.detail)}</p>
              </div>
            ))}
          </>
        )}
      </details>
    </>
  )
}
