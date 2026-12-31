import { MixedPayment, CashPanel, useCashInput } from './Payments.tsx'
import { currentCharges, unresolved as pendingOp, local } from './payments.ts'
import { t as translate } from './translate.ts'
import { clockText, primaryName, secondaryName, dishName } from './preferences.ts'
import { DishGrid, Options } from './Dishes.tsx'
import { Discount, useConsent } from './Menu.tsx'
import { ModeSwitch } from './Quick.tsx'
import { Approval } from './Approval.tsx'
import { useDraft } from './identity/Station.tsx'
import { useState } from 'react'
import { ArrowLeft, ChefHat, Banknote, Pencil } from 'lucide-react'
import type { OrderView, State, SplitPlan } from '@dinehalo/contracts'
import { PaidNotes, cashValue } from './Collections.tsx'
import { selectionPaths, type Offer } from '@dinehalo/pricing'
import { orderLabel, money, Modal, useNav, HoldTime, HoldSummary } from './ui.tsx'
import { GuestButton } from './Floor.tsx'
import { planFor, splitStatus, SplitWorkspace } from './Split.tsx'
import { Assistance } from './Service.tsx'
import type { Store } from './api.ts'
import { Seats, PortionEditor, seatLabel } from './PortionEditor.tsx'
type Props = { order: OrderView; state: State; api: Store; notify: (message: string) => void }
export function Lines({
  order,
  edit,
  showCancelled = false,
  selection,
  only,
}: {
  order: OrderView
  edit?: (id: string) => void
  showCancelled?: boolean
  only?: string[]
  selection?: {
    ids: string[]
    toggle: (id: string) => void
    resume: (id: string) => void
    fire: (id: string) => void
  }
}) {
  return (
    <>
      {order.portions
        .map((line, i) => ({ line, i }))
        .sort((a, b) =>
          selection ? Number(b.line.status === 'unsent') - Number(a.line.status === 'unsent') : 0,
        )
        .map(({ line, i }) => {
          if (only && !only.includes(line.id)) return null
          const cancelled = line.status === 'cancelled'
          if (cancelled && !showCancelled) return null
          const editable = edit && !cancelled && selection && !(line.paid && line.paid >= line.total)
          const ready = line.status === 'unsent' && !line.heldAt
          const content = (
            <>
              <span className="row">
                <b>
                  {i + 1} · {primaryName(line)}
                </b>
                <b className={cancelled ? 'line-through' : ''}>{money(line.total)}</b>
              </span>
              <small>{secondaryName(line)}</small>
              {!!line.paid && (
                <small className="block">
                  {translate('已收')} {money(line.paid)} · {translate('余额')}{' '}
                  {money(line.total - line.paid)}
                </small>
              )}
              {line.originTableId && (
                <small className="block">
                  {translate('录入')} {line.enteredBy ?? '—'} · {translate('归属')}{' '}
                  {line.creditedTo ?? '—'}
                </small>
              )}
              <span className="options">
                {line.choices
                  .map((o) => primaryName(o) + (o.extra ? ' +' + money(o.extra) : ''))
                  .join(' · ')}
              </span>
              {(line.source || line.discount) && (
                <small>
                  {translate(line.source)} {translate('· 折前')} {money(line.subtotal)}{' '}
                  {translate('· 优惠')} {money(line.discount ?? 0)} {translate('· 净额')}{' '}
                  {money(line.subtotal - (line.discount ?? 0))} {line.note}
                </small>
              )}
              {line.replaces && (
                <small>
                  {translate('重录自')} {line.replaces.slice(0, 8)} {translate('· 保留')}{' '}
                  {translate(line.keep?.join('、') || '无')}
                </small>
              )}
              {line.tax > 0 && (
                <small>
                  {translate('含税')} {money(line.tax)}
                </small>
              )}
              {line.heldAt && (
                <span className="hold-time">
                  {translate('已暂缓')} <HoldTime since={line.heldAt} />
                </span>
              )}
              <span className="row mt-2">
                {order.tableId && (
                  <span className="badge">
                    {line.originTableId && translate('原桌') + ' ' + line.originTableId + ' · '}
                    {translate(line.shared ? '跨桌共享' : seatLabel(line.seatNo))}
                  </span>
                )}
                {editable ? (
                  <span className="edit-link">
                    <Pencil size={15} />
                    {translate(line.status === 'sent' ? '已送厨 · 改退' : '编辑')}
                  </span>
                ) : (
                  <small>
                    {translate(cancelled ? '已撤销' : line.status === 'sent' ? '已送厨' : '未送厨')}
                  </small>
                )}
              </span>
            </>
          )
          return editable ? (
            <div className={ready ? 'send-line' : line.heldAt ? 'held-line' : ''} key={line.id}>
              {ready && (
                <label>
                  <input
                    type="checkbox"
                    aria-label={translate('送出第 ' + (i + 1) + ' 份')}
                    checked={selection.ids.includes(line.id)}
                    onChange={() => selection.toggle(line.id)}
                  />
                </label>
              )}
              <button
                className="line"
                aria-label={translate('编辑第 ' + (i + 1) + ' 份')}
                onClick={() => edit?.(line.id)}
              >
                {content}
              </button>
              {line.heldAt && (
                <div className="hold-actions">
                  <button
                    className="secondary"
                    aria-label={translate('恢复第 ' + (i + 1) + ' 份')}
                    onClick={() => selection.resume(line.id)}
                  >
                    {translate('恢复到待送')}
                  </button>
                  <button
                    className="primary"
                    aria-label={translate('立即叫起第 ' + (i + 1) + ' 份')}
                    onClick={() => selection.fire(line.id)}
                  >
                    {translate('立即叫起')}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div key={line.id} className="line">
              {content}
            </div>
          )
        })}
    </>
  )
}
export function Order({ order, state, api, notify, pay }: Props & { pay: (plan: SplitPlan) => void }) {
  const [discount, setDiscount] = useState(false)
  const [splitting, setSplitting] = useState(false)
  const plan = planFor(state, order.id)
  const [mix, mixed] = useState(false)
  const charges = currentCharges(state, order.id)
  const paymentLock = charges.some(
    (o) =>
      o.planId === order.check?.id || plan?.bills.some((b) => o.shares.some((s) => s.billId === b.id)),
  )
  const pendingCash = api.pendingOrders.includes(order.id)
  const stopCash =
    pendingCash ||
    paymentLock ||
    !!order.splitPaid ||
    (!!plan && (!plan.confirmed || plan.orderIds.length > 1))
  const [reviewed, review] = useState(false)

  const [replaces, setReplaces] = useDraft('replacement', '')
  const [end, setEnd] = useState('')
  const consent = useConsent()
  const modern = !!api.station || !!state.catalog.history.length
  const [offer, setOffer] = useDraft<Offer | undefined>('offer', undefined)
  const [seatNo, setSeat] = useDraft<number | null>('seat', null)
  const [shared, setShared] = useDraft('shared', false)
  const [editing, setEditing] = useDraft<{ portionId: string; version: number } | undefined>(
    'edit',
    undefined,
  )
  const [confirmation, setConfirmation] = useState<{
    kind: 'send' | 'firePortion' | 'cash' | 'cancelDraft' | 'cancelSent'
    ids?: string[]
    cashQuote?: string
    version: number
  }>()
  const dialog = confirmation?.kind
  const sending = dialog === 'send' || dialog === 'firePortion'
  const cashQuote = JSON.stringify([
    order.check?.id,
    order.check?.version,
    order.check?.due,
    plan?.id,
    plan?.quote,
  ])
  const stale =
    confirmation &&
    (confirmation.version !== order.version ||
      (dialog === 'cash' && confirmation.cashQuote !== cashQuote))
  const seats = state.tables.find((t) => t.id === order.tableId)?.seats ?? 0
  const label = orderLabel(order)
  const count = order.portions.filter((p) => p.status !== 'cancelled').length
  const go = useNav((s) => s.go)
  const [excluded, setExcluded] = useState<string[]>([])
  const ready = order.portions.filter((p) => p.status === 'unsent' && !p.heldAt)
  const selected = ready.filter((p) => !excluded.includes(p.id)).map((p) => p.id)
  const toggle = (id: string) =>
    setExcluded((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]))
  const batch = order.portions.filter((p) => confirmation?.ids?.includes(p.id))
  const late = batch.filter((p) => p.offer?.lunchOnly && p.offer.lunchOpen === false)
  const authorization =
    consent.ok && (!api.station || late.length)
      ? {
          ...consent.auth,
          scope: JSON.stringify([order.dayId, order.id, order.version, batch.map((l) => l.id)]),
        }
      : {}
  const waiting = order.unsentCount > 0
  const hasBill = !!order.check
  const unresolved = order.portions.some((p) => p.shared && p.status !== 'cancelled')
  const ref = { dayId: order.dayId, orderId: order.id, version: order.version }
  const session = state.dining?.sessions.find((s) => s.sessionId === order.sessionId)
  const linked = state.orders.filter(
    (o) =>
      o.sessionId === order.sessionId &&
      o.id !== order.id &&
      (o.status === 'draft' || o.status === 'sent'),
  )
  const addon = paymentLock || (!!order.splitPaid && order.portions.some((p) => p.whole))
  const blocked =
    !!session &&
    api.actor !== order.server &&
    (state.service?.assistance === 'owner' ||
      (state.service?.assistance === 'approval' && !api.station && !api.assistedBy(order)))
  const resumed = !!session?.lastPayment
  const disabled = api.busy || api.offline || !!api.uncertain
  const due = order.check?.due ?? 0
  const entry = useCashInput(due)
  const { tip: cashTip, setTip: setCashTip, tendered, setCash } = entry
  const allowTip = !!state.m7 && !!api.station && api.station.session.role !== 'server'
  const tip = allowTip ? cashValue(cashTip || '0') : 0
  const totalDue = due + Math.max(tip, 0)
  const invalidTip =
    entry.invalidTarget ||
    tip < 0 ||
    totalDue > 99999999 ||
    (tip > 0 && !!plan && (!plan.quote || plan.bills.reduce((sum, b) => sum + b.total, 0) !== due))
  const large =
    (!!state.changeConfigured || tip > 0) && tendered - totalDue >= (state.changeLimit ?? 5000)
  const nextBatch =
    state.tasks.reduce((n, task) => (task.orderId === order.id ? Math.max(n, task.batchNo) : n), 0) + 1
  async function add(item: Offer, choices: string[], note = '') {
    const result = await api.submit({
      ...ref,
      kind: 'add',
      ...(session?.groupId && shared && seatNo === null ? { shared: true } : {}),
      seatNo,
      code: item.code,
      revision: item.revision,
      ...(item.basis ? { basis: item.basis, note, paths: selectionPaths(item, choices) } : {}),
      ...(replaces ? { replaces } : {}),
      choices,
    })
    if (result) {
      setShared(false)
      setOffer(undefined)
      setReplaces('')
    }
  }
  async function confirm(keepOpen = false) {
    if (stale) return
    if (dialog === 'cancelDraft') {
      if (await api.submit({ ...ref, kind: 'cancelDraft' })) {
        notify(label + ' 未送订单已撤销')
        go('floor')
      }
    } else if (dialog === 'firePortion') {
      const portionId = confirmation?.ids?.[0]
      if (portionId && (await api.submit({ ...ref, kind: 'firePortion', portionId, ...authorization })))
        setConfirmation(undefined)
    } else if (dialog === 'send') {
      if (
        confirmation?.ids &&
        (await api.submit(
          { ...ref, kind: 'send', portionIds: confirmation.ids, ...authorization },
          keepOpen,
        ))
      ) {
        setConfirmation(undefined)
        setExcluded([])
      }
    } else if (dialog === 'cash' && order.check && !waiting && !stopCash && !unresolved) {
      if (invalidTip || stale || tendered < totalDue || (large && !reviewed)) return
      const result =
        tip > 0
          ? await api.submit({
              kind: 'takePayment',
              dayId: order.dayId,
              planId: plan?.id ?? order.check.id,
              quote: plan?.quote ?? String(order.version),
              method: 'cash',
              shares: plan
                ? plan.bills
                    .filter((b) => b.total > 0)
                    .map((b) => ({ billId: b.id, principal: b.total }))
                : [{ billId: order.check.id, principal: due }],
              tip,
              tendered,
              scenario: 'success',
              ...(large ? { reviewed: true } : {}),
            })
          : await api.submit({
              ...ref,
              kind: 'cash',
              ...(large ? { reviewed: true } : {}),
              checkId: order.check.id,
              tendered,
              ...(order.check.version
                ? { expectedCheck: { version: order.check.version, due: order.check.due } }
                : {}),
            })
      if (result) {
        notify(label + ' 已结清 · 收到 ' + money(tendered) + ' · 找零 ' + money(result.change!))
        go('floor')
      }
    }
  }
  return (
    <div className="split">
      <section className="workspace">
        <div className="row">
          <button
            className="secondary"
            onClick={() =>
              api.station?.locks('saveExit')
                ? api.station.complete('saveExit')
                : go(order.mode ? 'quick' : 'floor')
            }
          >
            <ArrowLeft size={20} />
            {translate(api.station?.locks('saveExit') ? '保存并退出' : order.mode ? '快单' : '桌台')}
          </button>
          <h1>
            {translate(label)}
            {translate(order.mode ? '' : ' · 堂食')}
          </h1>
          {session && <GuestButton session={session} api={api} />}
          {hasBill ? (
            <button className="secondary" onClick={() => go('kitchen')}>
              <ChefHat size={18} />
              {translate('查看厨房任务')}
            </button>
          ) : (
            <span className="badge">{translate('点餐中')}</span>
          )}
        </div>
        {session && state.service && <Assistance api={api} order={order} policy={state.service} />}
        {linked.map((o) => (
          <button key={o.id} className="secondary" onClick={() => go('floor', o.id)}>
            {translate('切换订单')} #{o.id.slice(0, 8)} · {money(o.total)}
          </button>
        ))}
        {addon && !linked.length && (
          <button
            className="secondary"
            onClick={async () => {
              const result = await api.submit({ ...ref, kind: 'addOn' })
              if (result) go('floor', result.entityId)
            }}
          >
            {translate('新开续单')}
          </button>
        )}
        <div className="mt-5">
          {order.mode ? (
            <ModeSwitch order={order} api={api} />
          ) : (
            <>
              {session?.groupId && (
                <div className="service row mb-2">
                  <b>
                    {translate('原单')} {session.sourceTableId} · {translate('当前位置')}{' '}
                    {session.tableId}
                  </b>
                  <label>
                    <input
                      type="checkbox"
                      checked={shared && seatNo === null}
                      disabled={seatNo !== null || blocked}
                      onChange={(e) => setShared(e.target.checked)}
                    />
                    {translate('跨桌共享')}
                  </label>
                </div>
              )}
              <Seats
                count={seats}
                value={seatNo}
                select={(n) => {
                  setSeat(n)
                  setShared(false)
                }}
              />
            </>
          )}
        </div>
        <DishGrid
          blocked={blocked || addon || pendingCash}
          state={state}
          api={api}
          hasBill={hasBill}
          pick={(o) => {
            if (o.groups.length) setOffer(o)
            else void add(o, [])
          }}
        />
      </section>
      <aside className="order-panel">
        <div className="row flex-wrap">
          <h2>{translate('订单明细')}</h2>
          {api.station?.session.role !== 'server' &&
            order.tableId &&
            order.check?.status === 'open' &&
            state.splits && (
              <button
                className="secondary"
                disabled={pendingCash}
                onClick={() => {
                  api.clear()
                  setSplitting(true)
                }}
              >
                {translate('分账')}
              </button>
            )}
          {api.station?.session.role !== 'server' && plan && state.settlements && (
            <button
              className="primary px-3"
              disabled={paymentLock || !plan.confirmed || !plan.quote || unresolved}
              onClick={() => {
                api.clear()
                pay(plan)
              }}
            >
              {translate('按账收款')}
            </button>
          )}
          {hasBill && state.m7 && api.station?.session.role !== 'server' && (
            <>
              <button
                className="secondary"
                disabled={
                  pendingCash ||
                  unresolved ||
                  !!(plan && (!plan.confirmed || !plan.quote)) ||
                  (!plan && waiting)
                }
                onClick={() => {
                  api.clear()
                  mixed(true)
                }}
              >
                {translate('混合收款')}
              </button>
              {mix && (
                <MixedPayment api={api} order={order} notify={notify} close={() => mixed(false)} />
              )}
            </>
          )}
          {hasBill && modern && (
            <button className="secondary" disabled={pendingCash} onClick={() => setDiscount(true)}>
              {translate('优惠')}
            </button>
          )}
          <small>
            {translate('共')} {count} {translate('份 · 未送')} {order.unsentCount}
          </small>
        </div>
        {paymentLock && (
          <small className="warning">
            {charges.some(pendingOp)
              ? local('付款待查', 'Payment pending')
              : local('部分已收', 'Partly paid')}{' '}
            · {local('请从混合收款继续', 'Continue via Mixed payment')}
          </small>
        )}
        {plan && (
          <small className={stopCash ? 'warning' : 'online'}>
            {translate(splitStatus(plan))} · {plan.bills.length} {translate('账单')}
            {plan.orderIds.length > 1 && translate(' · 请先解除合账再整单收款')}
          </small>
        )}
        {state.catalog.swaps
          .filter((s) => s.order_id === order.id && !s.replacement)
          .map((s) => {
            const old = order.portions.find((p) => p.id === s.original)!
            const current = state.menu.find((o) => o.code === old.code)
            const feedback: string[] = JSON.parse(s.feedback)
            const retained = feedback.flatMap((v, i) => (v === 'keep' ? [i + 1] : []))
            return (
              <div className="review" key={s.original}>
                {translate('待换菜 ·')} {dishName(old)} {s.original.slice(0, 8)} ·{' '}
                {old.choices.map(primaryName).join(' / ')}{' '}
                {translate(
                  feedback
                    .map(
                      (v, i) => i + 1 + ' ' + (v === 'keep' ? '保留' : v === 'redo' ? '重做' : '未制作'),
                    )
                    .join('、'),
                )}
                <div className="row">
                  <button
                    className="secondary"
                    disabled={!current || blocked}
                    onClick={() => {
                      setReplaces(s.original)
                      if (current)
                        setOffer({
                          ...current,
                          retained,
                          groups: current.groups.map((g, i) =>
                            retained.includes(Math.floor(i / 2) + 1)
                              ? { ...g, defaultId: old.choices[i]!.id }
                              : g,
                          ),
                        })
                    }}
                  >
                    {translate('重新录入')}
                  </button>
                  <button
                    disabled={blocked}
                    onClick={() => {
                      consent.reset()
                      setEnd(s.original)
                    }}
                  >
                    {translate('结束换菜')}
                  </button>
                </div>
              </div>
            )
          })}
        <HoldSummary order={order} />
        {ready.length > 0 && (
          <div className="row batch-bar">
            <b>
              {translate('本批选中')} {selected.length} {translate('份')}
            </b>
            <button
              onClick={() => setExcluded(selected.length === ready.length ? ready.map((p) => p.id) : [])}
            >
              {translate(selected.length === ready.length ? '取消全选' : '全选未送')}
            </button>
          </div>
        )}
        <div className="grow min-h-0 overflow-auto">
          {!count && (
            <>
              <p className="muted py-6">
                {translate(hasBill ? '已全部退菜。可继续点菜或经经理批准撤单。' : '从左侧选择菜品')}
              </p>
              <button
                className="secondary"
                onClick={async () => {
                  if (order.portions.length) {
                    setConfirmation({
                      kind: hasBill ? 'cancelSent' : 'cancelDraft',
                      version: order.version,
                    })
                    return
                  }
                  if (await api.submit({ ...ref, kind: 'cancelEmpty' })) {
                    notify(label + (resumed ? ' 续单已撤销' : ' 空桌已撤销'))
                    go('floor')
                  }
                }}
              >
                {translate(
                  order.mode
                    ? '撤销快单'
                    : resumed
                      ? '撤销续单'
                      : hasBill
                        ? '撤销已送订单并关桌'
                        : order.portions.length
                          ? '撤销未送订单并关桌'
                          : '撤销空桌',
                )}
              </button>
            </>
          )}
          {session?.groupId &&
            order.portions
              .filter((p) => p.shared && p.status !== 'cancelled')
              .map((p) => (
                <div className="row review" key={p.id}>
                  <span>
                    {translate('跨桌共享')} · {p.code} · {translate('归属')} {session.sourceTableId}
                  </span>
                  <button
                    className="secondary"
                    disabled={blocked}
                    onClick={() => void api.submit({ ...ref, kind: 'resolveShared', portionId: p.id })}
                  >
                    {translate('确认归属')}
                  </button>
                </div>
              ))}
          {!!order.splitPaid && <PaidNotes order={order} api={api} />}
          <fieldset disabled={blocked || pendingCash}>
            <Lines
              order={order}
              selection={{
                ids: selected,
                toggle,
                resume: (portionId) => void api.submit({ ...ref, kind: 'resumePortion', portionId }),
                fire: (id) => {
                  api.clear()
                  consent.reset()
                  setConfirmation({ kind: 'firePortion', version: order.version, ids: [id] })
                },
              }}
              edit={(portionId) => {
                api.clear()
                setEditing({ portionId, version: order.version })
              }}
            />
          </fieldset>
        </div>
        <div className="totals">
          {!!order.splitPaid && (
            <div className="row">
              <span>{translate('累计实收')}</span>
              <b>{money(order.splitPaid)}</b>
            </div>
          )}
          <div className="row">
            <strong>{translate('预计总额')}</strong>
            <h1>{money(order.total)}</h1>
          </div>
          <div className="row">
            <span>{translate('正式应收')}</span>
            <b>{money(due)}</b>
          </div>
        </div>
        {waiting && hasBill && (
          <small className="warning">{translate('未送菜品须先送厨或撤销才能结账')}</small>
        )}
        <div className="order-actions">
          {(waiting || !hasBill) && (
            <button
              className="primary"
              disabled={blocked || !selected.length}
              onClick={() => {
                api.clear()
                consent.reset()
                setConfirmation({ kind: 'send', version: order.version, ids: selected })
              }}
            >
              <ChefHat size={20} />
              {translate('提交厨房')}
            </button>
          )}
          {api.station?.session.role !== 'server' && hasBill && (
            <button
              className={waiting ? 'secondary' : 'primary'}
              disabled={stopCash || unresolved || waiting || !count || due <= 0}
              onClick={() => {
                api.clear()
                review(false)
                setCash('')
                setCashTip('')
                setConfirmation({ kind: 'cash', version: order.version, cashQuote })
              }}
            >
              <Banknote size={20} />
              {translate('现金结账')}
            </button>
          )}
        </div>
      </aside>
      {end && (
        <Modal title={translate('结束换菜 · 不重录')} api={api} close={() => setEnd('')}>
          {consent.form}
          <button
            className="primary"
            disabled={!consent.ok || disabled}
            onClick={async () => {
              if (await api.submit({ ...ref, kind: 'endSwap', portionId: end, ...consent.auth }))
                setEnd('')
            }}
          >
            {translate('确认结束')}
          </button>
        </Modal>
      )}
      {discount && <Discount api={api} order={order} close={() => setDiscount(false)} />}
      {splitting && <SplitWorkspace api={api} order={order} close={() => setSplitting(false)} />}
      {editing && (
        <PortionEditor
          order={order}
          seats={seats}
          {...editing}
          api={api}
          close={() => setEditing(undefined)}
        />
      )}
      {offer && (
        <Options
          guard={!!order.mode}
          offer={offer}
          api={api}
          tax={offer.tax ?? state.store.taxBps}
          add={add}
          close={() => {
            setOffer(undefined)
            setReplaces('')
          }}
        />
      )}
      {dialog === 'cancelSent' && (
        <Modal
          api={api}
          title={translate('撤销已送订单 · ' + label)}
          close={() => setConfirmation(undefined)}
        >
          {stale && <div role="alert">{translate('订单已更新，请关闭后重新核对。')}</div>}
          <Approval
            mode={state.store.approvalMode}
            action={order.mode || resumed ? '撤单' : '关桌'}
            required
            disabled={disabled || !!stale}
            back={() => setConfirmation(undefined)}
            submit={async (authorization) => {
              if (await api.submit({ ...ref, kind: 'cancelSent', ...authorization })) {
                notify(label + (resumed ? ' 续单已撤销' : order.mode ? ' 已撤单' : ' 已撤销订单并关桌'))
                go('floor')
              }
            }}
          >
            {translate('全部菜品已撤销。将关闭原账单，不产生收款或额外返还。')}
          </Approval>
        </Modal>
      )}
      {dialog && dialog !== 'cancelSent' && (
        <Modal
          api={api}
          title={translate(
            dialog === 'cancelDraft'
              ? '撤销未送订单 · ' + label
              : sending
                ? label +
                  (dialog === 'send' ? ' · 确认送厨 · 第 ' : ' · 立即叫起 · 第 ') +
                  nextBatch +
                  ' 批'
                : '现金结账 · ' + label,
          )}
          close={() => setConfirmation(undefined)}
        >
          {stale && !api.uncertain && !api.busy && (
            <div role="alert">{translate('订单已更新，请关闭后重新核对。')}</div>
          )}
          {dialog === 'cancelDraft' ? (
            <p className="py-6">{translate('全部菜品均已撤销。确认撤单并保留撤销记录？')}</p>
          ) : sending ? (
            <div className="my-5">
              {batch.some((p) => p.offer?.lunchOnly) && (
                <details open={!!late.length}>
                  <summary>{translate('核对过时午餐 · 仅批准本批')}</summary>
                  {batch
                    .filter((p) => p.offer?.lunchOnly)
                    .map((p) => (
                      <p key={p.id}>
                        {dishName(p)} {translate('· 录入')} {clockText(p.added!, p.offer!.zone!)} ·{' '}
                        {p.offer?.lunchHours} · {money(p.total)}
                      </p>
                    ))}
                  {consent.form}
                </details>
              )}
              <Lines order={order} only={batch.map((p) => p.id)} />
              <div className="row mt-4">
                <span>
                  {translate('本批')} {batch.length} {translate('份')}
                </span>
                <b>{money(batch.reduce((n, p) => n + p.total, 0))}</b>
              </div>
              <p className="muted mt-2">{translate('仅送出以上菜品，未连接打印机。')}</p>
            </div>
          ) : (
            <>
              <CashPanel
                entry={entry}
                principal={due}
                total={totalDue}
                invalid={invalidTip}
                review={review}
                allowTip={allowTip}
                autoFocus
              />
              {large && !invalidTip && (
                <label>
                  <input type="checkbox" checked={reviewed} onChange={(e) => review(e.target.checked)} />
                  {translate('已核对大额找零')}
                </label>
              )}
            </>
          )}
          <button
            className="primary w-full"
            disabled={
              disabled ||
              stale ||
              (dialog === 'cash'
                ? stopCash ||
                  unresolved ||
                  waiting ||
                  invalidTip ||
                  tendered < totalDue ||
                  (large && !reviewed)
                : sending && (!batch.length || (!!api.station && !!late.length && !consent.ok)))
            }
            onClick={() => void confirm()}
          >
            {translate(
              dialog === 'cancelDraft'
                ? order.mode
                  ? '确认撤单'
                  : resumed
                    ? '确认撤销续单'
                    : '确认关桌'
                : dialog === 'send'
                  ? '确认提交'
                  : dialog === 'firePortion'
                    ? '确认叫起'
                    : '确认收款',
            )}
          </button>
          {dialog === 'send' &&
            api.station?.locks('send') &&
            api.station.session.policy?.allowContinue && (
              <button
                className="secondary"
                disabled={disabled || stale || !batch.length || (!!late.length && !consent.ok)}
                onClick={() => void confirm(true)}
              >
                {translate('送厨并继续')}
              </button>
            )}
        </Modal>
      )}
    </div>
  )
}
