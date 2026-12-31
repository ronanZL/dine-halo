import { useRef, useState } from 'react'
import type { M7Op, M7Totals, Scenario, State, OrderView } from '@dinehalo/contracts'
import type { Store } from './api.ts'
import { cashValue, cashKeys } from './Collections.tsx'
import { staffLabel } from './identity/staff.ts'
import { money, Modal, orderLabel } from './ui.tsx'
import { primaryName, stamp } from './preferences.ts'
import { t } from './translate.ts'
import {
  actionName,
  closingIssues,
  local,
  paymentHistory,
  principalFor,
  signed,
  statusName,
  unresolved,
} from './payments.ts'
import './payments.css'

function ScenarioPicker({ value, select }: { value: Scenario; select: (s: Scenario) => void }) {
  return (
    <label>
      {local('模拟渠道结果', 'Simulate response')}
      <select
        aria-label={local('模拟渠道结果', 'Simulate response')}
        value={value}
        onChange={(e) => select(e.target.value as Scenario)}
      >
        <option value="success">{local('成功', 'Success')}</option>
        <option value="decline">{local('明确拒绝', 'Declined')}</option>
        <option value="timeout">{local('超时 · 等待核对', 'Timeout · review required')}</option>
        <option value="late">{local('晚到成功 · 自动查询', 'Late approval · auto-query')}</option>
        <option value="lost">{local('已扣款 · 丢回执', 'Charged · lost response')}</option>
      </select>
    </label>
  )
}

function Amount({
  label,
  value,
  set,
  placeholder = '0.00',
}: {
  label: string
  value: string
  set: (v: string) => void
  placeholder?: string
}) {
  return (
    <label>
      {label}
      <input
        inputMode="decimal"
        maxLength={9}
        className="cash"
        value={value}
        aria-label={label}
        placeholder={placeholder}
        aria-invalid={!!value && cashValue(value) < 0}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}
export function useCashInput(principal: number) {
  const [cash, writeCash] = useState('')
  const [manual, writeTip] = useState('')
  const [target, writeTarget] = useState<string>()
  const tendered = cashValue(cash)
  const excess = tendered - principal
  const requested = target === undefined ? 0 : cashValue(target)
  const invalidTarget = target !== undefined && (requested < 0 || requested > excess || principal <= 0)
  const tip =
    target === undefined ? manual : invalidTarget ? '' : ((excess - requested) / 100).toFixed(2)
  function setTip(value: string) {
    writeTarget(undefined)
    writeTip(value)
  }
  function setCash(value: string) {
    if (target !== undefined) setTip('')
    writeCash(value)
  }
  function setTarget(value: string | undefined) {
    writeTip('')
    writeTarget(value)
  }
  return { cash, setCash, tip, setTip, target, setTarget, tendered, invalidTarget }
}

export function CashPanel({
  entry,
  principal,
  total,
  invalid,
  allowTip = true,
  review,
  autoFocus = false,
}: {
  entry: ReturnType<typeof useCashInput>
  principal: number
  total: number
  invalid: boolean
  allowTip?: boolean
  review: (value: boolean) => void
  autoFocus?: boolean
}) {
  const { cash, setCash, tendered, tip, setTip, target, setTarget, invalidTarget } = entry
  const change = tendered - total
  const exact = invalid || target !== undefined ? principal : total
  const shortcuts = cashKeys(exact)
    .filter((n) => n !== 3000 || exact > 1000)
    .slice(0, 4)
  const label = autoFocus ? t('收到现金') : t('交入现金')
  return (
    <div className="cash-panel">
      <div className="row">
        <h3>{autoFocus ? local('订单金额', 'Order amount') : local('本次本金', 'Principal')}</h3>
        <h1>{principal > 0 ? money(principal) : '—'}</h1>
      </div>
      <label className="row">
        {label} (USD)
        <input
          className="cash"
          aria-label={label}
          autoFocus={autoFocus}
          inputMode="decimal"
          value={cash}
          onChange={(e) => {
            if (/^\d{0,6}(\.\d{0,2})?$/.test(e.target.value)) {
              review(false)
              setCash(e.target.value)
            }
          }}
        />
      </label>
      <div className="cash-shortcuts">
        {[exact, ...shortcuts].map((n, i) => (
          <button
            type="button"
            className="secondary"
            key={i}
            disabled={exact <= 0}
            onClick={() => {
              review(false)
              setCash((n / 100).toFixed(2))
            }}
          >
            {i ? '$' + n / 100 : t('正好')}
          </button>
        ))}
      </div>
      {allowTip && (
        <>
          <TipField
            label={local('现金小费', 'Cash tip')}
            value={tip}
            set={(v) => {
              review(false)
              setTip(v)
            }}
            tendered={tendered}
            principal={principal}
          />
          <div className="row cash-target">
            <button
              type="button"
              className="secondary"
              disabled={target === undefined && (principal <= 0 || tendered <= principal)}
              onClick={() => {
                review(false)
                setTarget(target === undefined ? '' : undefined)
              }}
            >
              {target === undefined
                ? local('指定找零', 'Set change')
                : local('取消指定', 'Cancel change')}
            </button>
            {target !== undefined && (
              <label>
                {local('指定找零金额', 'Change to return')}{' '}
                <input
                  aria-label={local('指定找零金额', 'Change to return')}
                  inputMode="decimal"
                  className="cash"
                  autoFocus
                  maxLength={9}
                  value={target}
                  aria-invalid={invalidTarget}
                  onChange={(e) => {
                    review(false)
                    setTarget(e.target.value)
                  }}
                />
              </label>
            )}
            {target === undefined && (
              <span>
                {local('收款合计', 'Total due')} <b>{invalid ? '—' : money(total)}</b>
              </span>
            )}
          </div>
          {target !== undefined && (
            <div className="row">
              <small className={invalidTarget ? 'warning' : ''}>
                {invalidTarget
                  ? local('找零范围', 'Change range') +
                    ' $0.00 – ' +
                    money(Math.max(0, tendered - principal))
                  : local('已按指定找零计算小费', 'Tip calculated from change')}
              </small>
              <span>
                {local('收款合计', 'Total due')} <b>{invalid ? '—' : money(total)}</b>
              </span>
            </div>
          )}
        </>
      )}
      <div className="row cash-change">
        <b>{local('应找零', 'Change due')}</b>
        <strong className="m7-change">
          {invalid ? '—' : change >= 0 ? money(change) : cash ? t('现金不足') : '—'}
        </strong>
      </div>
    </div>
  )
}

function TipField({
  label,
  principal,
  value,
  set,
  tendered,
  placeholder,
}: {
  label: string
  principal: number
  value: string
  set: (v: string) => void
  tendered?: number
  placeholder?: string
}) {
  const [more, toggle] = useState(false)
  const field = useRef<HTMLDivElement>(null)
  const amount = cashValue(value || '0')
  const pick = (n: number) => set((n / 100).toFixed(2))
  const extra = (tendered ?? 0) - principal
  return (
    <div className="tip-field" ref={field}>
      <Amount
        label={label}
        value={value}
        set={set}
        placeholder={placeholder ?? local('自定义', 'Custom')}
      />
      <div className="tip-options">
        {(tendered === undefined || more) &&
          [15, 18, 20, 25].map((rate) => (
            <button
              type="button"
              className="secondary"
              key={rate}
              disabled={principal <= 0}
              onClick={() => pick(Math.round((principal * rate) / 100))}
            >
              {rate}%
            </button>
          ))}
        <button type="button" className="secondary" onClick={() => pick(0)}>
          {local('无小费', 'No tip')}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            const input = field.current?.querySelector('input')
            input?.focus()
            input?.select()
          }}
        >
          {local('自定义', 'Custom')}
        </button>
        {tendered !== undefined && (
          <button
            type="button"
            className="secondary"
            disabled={principal <= 0 || amount < 0 || extra <= amount}
            onClick={() => pick(extra)}
          >
            {local('找零转小费', 'Tip the change')}
          </button>
        )}
        {tendered !== undefined && (
          <button type="button" className="secondary" aria-expanded={more} onClick={() => toggle(!more)}>
            {more ? local('收起', 'Collapse') : local('更多百分比', 'More %')}
          </button>
        )}
      </div>
    </div>
  )
}
function blocked(api: Store) {
  return api.busy || api.offline || !!api.uncertain || !!api.pendingCash
}
function boundDevice(api: Store) {
  return api.state?.m7?.devices['POS-' + api.terminal]
}

export function MixedPayment({
  api,
  order,
  notify,
  close,
}: {
  api: Store
  order: OrderView
  notify: (id: string) => void
  close: () => void
}) {
  const state = api.state!
  const m = state.m7!
  const plan = state.splits?.find((p) => p.orderIds.includes(order.id))
  const planId = plan?.id ?? order.check!.id
  const quote = plan ? plan.quote : String(order.version)
  const orders = state.orders.filter((o) => (plan ? plan.orderIds.includes(o.id) : o.id === order.id))
  const ops = m.ops.filter((o) => o.planId === planId)
  const charges = ops.filter(
    (o) =>
      o.action === 'charge' &&
      o.status !== 'notApplied' &&
      !ops.some((a) => a.action === 'void' && a.paymentId === o.paymentId && a.status === 'succeeded'),
  )
  const bills = (
    plan?.bills ?? [
      {
        id: order.check!.id,
        number: 1,
        name: '',
        total: order.check!.due,
        portionIds: order.portions.filter((p) => p.status === 'sent').map((p) => p.id),
      },
    ]
  ).map((b) => {
    const paid = principalFor(
      charges.filter((o) => o.status === 'succeeded'),
      b.id,
    )
    const held = principalFor(charges.filter(unresolved), b.id)
    return { ...b, paid, held, available: b.total - paid - held }
  })
  const [parts, allocate] = useState<Record<string, string>>({})
  const [partial, split] = useState(false)
  const [picked, pick] = useState<string[]>(bills.length === 1 ? [bills[0]!.id] : [])
  const [card, setCard] = useState(false)
  const [checked, check] = useState(false)
  const [scenario, setScenario] = useState<Scenario>('success')
  const [last, setLast] = useState('')
  const [reviewedQuote, freeze] = useState<string>()
  const current = JSON.stringify([
    planId,
    quote,
    m.diningAfter,
    m.quickAfter,
    boundDevice(api),
    bills.map((b) => [b.id, b.available]),
  ])
  const stale = reviewedQuote !== undefined && reviewedQuote !== current
  const device = boundDevice(api)
  const busyDevice = m.ops.some((o) => o.method === 'card' && o.deviceId === device && unresolved(o))
  const after = card && (order.mode ? m.quickAfter : m.diningAfter)
  const selected = bills.filter((b) => picked.includes(b.id))
  const shares = selected.map((b) => ({
    billId: b.id,
    principal: partial ? cashValue(parts[b.id] ?? '') : b.available,
  }))
  const principal = shares.reduce((s, b) => s + b.principal, 0)
  const entry = useCashInput(principal)
  const { tip, setTip, setCash } = entry
  const gratuity = after ? null : cashValue(tip || '0')
  const total = principal + (gratuity ?? 0)
  const tendered = card ? 0 : entry.tendered
  const change = tendered - total
  const large = !card && change >= (state.changeLimit ?? 5000)
  const invalidPrincipal =
    !selected.length || shares.some((s, i) => s.principal <= 0 || s.principal > selected[i]!.available)
  const invalid = entry.invalidTarget || invalidPrincipal || (gratuity ?? 0) < 0 || total > 99999999
  const pending = plan
    ? plan.pending?.some(
        (p) =>
          !p.billIds.length ||
          p.billIds.some((id) => picked.includes(id)) ||
          picked.length === bills.length,
      )
    : order.unsentCount > 0
  const locked =
    blocked(api) ||
    stale ||
    invalid ||
    !quote ||
    pending ||
    (plan && !plan.confirmed) ||
    (large && !checked) ||
    (card ? !device || busyDevice : change < 0)
  function reset() {
    check(false)
    setCash('')
    setTip('')
    allocate({})
    setScenario('success')
  }
  async function pay() {
    if (locked || !quote) return
    const result = await api.submit({
      kind: 'takePayment',
      planId,
      quote,
      dayId: order.dayId,
      method: card ? 'card' : 'cash',
      shares,
      tip: gratuity,
      tendered,
      scenario: card ? scenario : 'success',
      ...(large ? { reviewed: true } : {}),
    })
    if (!result) return
    notify(result.entityId)
    freeze(undefined)
    setLast(
      card
        ? local('请核对渠道结果', 'Check the payment status')
        : local('上笔净收', 'Last received') +
            ' ' +
            money(total) +
            ' · ' +
            t('找零') +
            ' ' +
            money(change),
    )
    reset()
    split(false)
    pick(bills.length === 1 ? [bills[0]!.id] : [])
  }
  return (
    <Modal title={local('混合收款', 'Mixed payment')} api={api} close={close}>
      <div
        className="collection m7"
        onChangeCapture={() => freeze(reviewedQuote ?? current)}
        onClickCapture={() => freeze(reviewedQuote ?? current)}
      >
        {stale && (
          <div role="alert">
            {t('账单已变化，请重新核对')}
            <button
              onClick={() => {
                freeze(undefined)
                reset()
                pick([])
              }}
            >
              {t('重新核对')}
            </button>
          </div>
        )}
        <div className="row">
          <b>{orders.map((o) => t(orderLabel(o))).join(' / ')}</b>
          {last && <strong role="status">{last}</strong>}
          <div className="flex gap-2">
            {[false, true].map((v) => (
              <button
                key={String(v)}
                className={partial === v ? 'primary' : 'secondary'}
                aria-pressed={partial === v}
                onClick={() => {
                  split(v)
                  reset()
                }}
              >
                {v ? local('部分付款', 'Partial payment') : local('付清所选', 'Pay in full')}
              </button>
            ))}
          </div>
        </div>
        <div className="collect-columns">
          <section>
            {bills.map((b) => (
              <article key={b.id} className="m7-check">
                <label>
                  <input
                    type="checkbox"
                    checked={picked.includes(b.id)}
                    disabled={b.available <= 0}
                    onChange={(e) => {
                      pick(e.target.checked ? [...picked, b.id] : picked.filter((id) => id !== b.id))
                      setTip('')
                      check(false)
                    }}
                  />
                  <b>
                    {t('账单')} {b.number} {b.name}
                  </b>
                  <strong>{money(b.total)}</strong>
                </label>
                <div>
                  {t('已收')} {money(b.paid)} · {local('待查', 'Pending')} {money(b.held)} ·{' '}
                  <b>
                    {local('可收', 'Available')} {money(b.available)}
                  </b>
                </div>
                {partial && picked.includes(b.id) && (
                  <Amount
                    label={local('本金', 'Principal') + ' ' + b.number}
                    value={parts[b.id] ?? ''}
                    set={(v) => {
                      allocate({ ...parts, [b.id]: v })
                      setTip('')
                      check(false)
                    }}
                  />
                )}
                <details>
                  <summary>{t('订单明细')}</summary>
                  <small className="break-all">{b.id}</small>
                  {orders.flatMap((o) =>
                    o.portions
                      .filter((p) => b.portionIds.includes(p.id))
                      .map((p) => (
                        <p key={p.id}>
                          {t(orderLabel(o))} · {primaryName(p)}
                        </p>
                      )),
                  )}
                </details>
              </article>
            ))}
            {ops
              .slice()
              .reverse()
              .map((o) => (
                <p key={o.id} className={unresolved(o) ? 'warning' : ''}>
                  {actionName(o.action)} ·{' '}
                  {o.method === 'cash' ? t('现金') : local('模拟刷卡', 'Simulated card')}{' '}
                  {signed(o.amount)} · {statusName(o.status)}{' '}
                  <small className="block break-all">{o.id}</small>
                </p>
              ))}
          </section>
          <section>
            <div className="flex gap-2">
              <button
                className={!card ? 'primary' : 'secondary'}
                onClick={() => {
                  setCard(false)
                  reset()
                }}
              >
                {t('现金')}
              </button>
              {m.simulation && (
                <button
                  className={card ? 'primary' : 'secondary'}
                  onClick={() => {
                    setCard(true)
                    reset()
                  }}
                >
                  {local('模拟刷卡', 'Simulated card')}
                </button>
              )}
            </div>
            {card && (
              <>
                <p className="warning">
                  {!device
                    ? local(
                        '请在设置 → 支付设置中绑定刷卡机',
                        'Bind a reader in Settings → Payment settings',
                      )
                    : device +
                      (busyDevice
                        ? ' · ' + local('待查，暂停刷卡', 'Pending verification, reader paused')
                        : '')}
                </p>
                <ScenarioPicker value={scenario} select={setScenario} />
              </>
            )}
            {card ? (
              <>
                {after ? (
                  <p>{local('餐后逐笔补小费', 'Add tip after payment')}</p>
                ) : (
                  <TipField
                    principal={invalidPrincipal ? 0 : principal}
                    label={local('卡款小费', 'Card tip')}
                    value={tip}
                    set={(v) => {
                      setTip(v)
                      check(false)
                    }}
                  />
                )}
                <div className="row">
                  <b>{local('收款合计', 'Total due')}</b>
                  <h1>{invalid ? '—' : money(total)}</h1>
                </div>
              </>
            ) : (
              <>
                <CashPanel
                  entry={entry}
                  principal={invalidPrincipal ? 0 : principal}
                  total={total}
                  invalid={invalid}
                  review={check}
                />
                {large && !invalid && (
                  <label className="warning">
                    <input type="checkbox" checked={checked} onChange={(e) => check(e.target.checked)} />
                    {t('已核对大额找零')}
                  </label>
                )}
              </>
            )}
            {pending && <p className="warning">{t('请核对未送菜品的付款归属')}</p>}
            <button className="primary w-full" disabled={locked} onClick={() => void pay()}>
              {card
                ? local('确认刷卡', 'Confirm card payment')
                : local('确认收现', 'Confirm cash payment')}
            </button>
          </section>
        </div>
      </div>
    </Modal>
  )
}

function Reason({ value, set }: { value: string; set: (v: string) => void }) {
  return (
    <label>
      {t('操作原因')}
      <input maxLength={160} value={value} onChange={(e) => set(e.target.value)} />
    </label>
  )
}
function ReviewPayment({ op, api }: { op: M7Op; api: Store }) {
  const [reason, set] = useState('')
  const day = api.state!.days.find((d) => !d.closed)
  async function review(result: 'succeeded' | 'notApplied') {
    if (day)
      await api.submit(
        { kind: 'paymentReview', operationId: op.id, dayId: day.id, result, reason: reason.trim() },
        false,
        { manager: true },
      )
  }
  return (
    <fieldset disabled={!day || blocked(api)}>
      <p>
        {local(
          '仅模拟渠道返回结果，须核对原交易并批准。',
          'Simulate the original channel response. Verify and approve.',
        )}
      </p>
      <Reason value={reason} set={set} />
      <div className="flex flex-wrap gap-2">
        <button className="secondary" disabled={!reason.trim()} onClick={() => void review('succeeded')}>
          {local('模拟查单成功', 'Simulate approved')}
        </button>
        <button
          className="secondary"
          disabled={!reason.trim() || op.scenario === 'lost'}
          onClick={() => void review('notApplied')}
        >
          {local('模拟明确未生效', 'Simulate not applied')}
        </button>
      </div>
    </fieldset>
  )
}
export function ReaderSettings({ api }: { api: Store }) {
  const m = api.state?.m7
  if (!m?.simulation || !api.station?.manager) return null
  return (
    <div className="m7 collection">
      <h2>{local('模拟支付', 'Simulated payments')}</h2>
      <Reader api={api} key={[boundDevice(api), m.diningAfter, m.quickAfter].join()} />
    </div>
  )
}
function Reader({ api }: { api: Store }) {
  const m = api.state!.m7!
  const current = boundDevice(api)
  const [id, set] = useState(current ?? '')
  const [dining, setDining] = useState(m.diningAfter)
  const [quick, setQuick] = useState(m.quickAfter)
  const day = api.state!.days.find((d) => !d.closed)
  return (
    <div
      className="review"
      data-unsaved={id !== (current ?? '') || dining !== m.diningAfter || quick !== m.quickAfter}
    >
      <b>
        {local('本机刷卡机', 'Reader at this station')} · {current ?? local('未绑定', 'Unbound')}
      </b>
      {api.station?.manager && (
        <fieldset disabled={blocked(api) || !day}>
          <label>
            {local('刷卡机编号', 'Reader ID')}
            <input maxLength={64} value={id} onChange={(e) => set(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-4">
            <label>
              <input type="checkbox" checked={dining} onChange={(e) => setDining(e.target.checked)} />
              {local('堂食餐后补小费', 'Table service · tip after payment')}
            </label>
            <label>
              <input type="checkbox" checked={quick} onChange={(e) => setQuick(e.target.checked)} />
              {local('快单及自取餐后补小费', 'Quick orders and pickup · tip after payment')}
            </label>
            <button
              data-save
              className="secondary"
              disabled={!/^[a-zA-Z0-9_-]{1,64}$/.test(id)}
              onClick={() =>
                day &&
                void api.submit({
                  kind: 'paymentDevice',
                  deviceId: id,
                  dayId: day.id,
                  diningAfter: dining,
                  quickAfter: quick,
                })
              }
            >
              {current ? local('保存设置', 'Save settings') : local('绑定本机', 'Bind reader')}
            </button>
          </div>
          {!day && <p className="warning">{local('请先开启营业日', 'Open a business day first')}</p>}
        </fieldset>
      )}
    </div>
  )
}

function Adjustment({ api, charge, tipsOnly }: { api: Store; charge: M7Op; tipsOnly: boolean }) {
  const state = api.state!
  const day = state.days.find((d) => !d.closed)
  const { busy, revision, voided, refunds, tip, net } = paymentHistory(state.m7!.ops, charge.paymentId)
  const [action, choose] = useState<'refund' | 'tip' | 'void'>()
  const [reason, explain] = useState('')
  const [value, setValue] = useState('')
  const [parts, setParts] = useState<Record<string, string>>({})
  const [scenario, select] = useState<Scenario>('success')
  if (voided || busy || !day || charge.status !== 'succeeded') return null
  const sameBatch = day.id === charge.dayId
  const card = charge.method === 'card'
  const tipRequired = tip === null
  if (tipsOnly && (!card || !sameBatch || refunds.length)) return null
  const canVoid =
    sameBatch &&
    !refunds.length &&
    charge.orderIds.every((id) =>
      state.orders.some((o) => o.id === id && ['draft', 'sent'].includes(o.status)),
    )
  const budget = (tip ?? 0) - refunds.reduce((n, r) => n + (r.tip ?? 0), 0)
  const manager = action !== 'tip' || !tipRequired
  const tipInput = cashValue(value || (action === 'tip' ? '' : '0'))
  const amounts = charge.shares.map((s) => ({
    billId: s.billId,
    left: s.principal - principalFor(refunds, s.billId),
    principal: cashValue(parts[s.billId] || '0'),
  }))
  const shares = amounts
    .filter((p) => p.principal > 0)
    .map(({ billId, principal }) => ({ billId, principal }))
  const total = shares.reduce((n, p) => n + p.principal, tipInput)
  const invalid =
    tipInput < 0 ||
    (manager && !reason.trim()) ||
    (action === 'tip' && tip === tipInput) ||
    (action === 'refund' &&
      (total <= 0 || tipInput > budget || amounts.some((s) => s.principal < 0 || s.principal > s.left)))
  function reset(next?: typeof action) {
    choose(next)
    setValue('')
    explain('')
    setParts({})
    select('success')
  }
  async function submit() {
    if (!action || !day || invalid) return
    if (
      await api.submit(
        {
          kind: 'adjustPayment',
          dayId: day.id,
          paymentId: charge.paymentId,
          action,
          revision,
          tip: tipInput,
          shares,
          scenario,
          ...(manager ? { reason: reason.trim() } : {}),
        },
        false,
        { manager },
      )
    )
      reset()
  }
  return (
    <fieldset disabled={blocked(api)}>
      <div className="row">
        <b>
          {local('当前净收', 'Current net')} {signed(net)}
        </b>
        <b className={tipRequired ? 'warning' : ''}>
          {tipRequired ? local('待补小费', 'Tip needed') : actionName('tip') + ' ' + money(tip)}
        </b>
      </div>
      <div className="flex gap-2 flex-wrap">
        {card && sameBatch && !refunds.length && (
          <button className="secondary" onClick={() => reset('tip')}>
            {tipRequired ? local('补小费', 'Add tip') : local('修改小费', 'Change tip')}
          </button>
        )}
        {!tipsOnly && canVoid && (
          <button className="secondary" onClick={() => reset('void')}>
            {actionName('void')}
          </button>
        )}
        {!tipsOnly && !tipRequired && net > 0 && (
          <button className="secondary" onClick={() => reset('refund')}>
            {actionName('refund')}
          </button>
        )}
      </div>
      {action && (
        <div className="m7-edit">
          {action === 'tip' && (
            <TipField
              principal={charge.shares.reduce((n, s) => n + s.principal, 0)}
              label={local('小费总额', 'New total tip')}
              placeholder={local('含零必填', 'Enter 0 if none')}
              value={value}
              set={setValue}
            />
          )}
          {action === 'void' && (
            <p>
              {local('整笔撤销并恢复原账应收', 'Reverse the full payment and restore balances')} ·{' '}
              {money(net)}
            </p>
          )}
          {action === 'refund' && (
            <>
              <p>
                {local(
                  '退款不恢复欠款，记在本批次',
                  'Refund in current batch without reopening balances',
                )}{' '}
                · {day.id}
              </p>
              {amounts.map((s) => (
                <Amount
                  key={s.billId}
                  label={local('退本金', 'Refund principal') + ' · ' + s.billId + ' ≤ ' + money(s.left)}
                  value={parts[s.billId] ?? ''}
                  set={(v) => setParts({ ...parts, [s.billId]: v })}
                />
              ))}
              <Amount
                label={local('退小费', 'Refund tip') + ' ≤ ' + money(budget)}
                value={value}
                set={setValue}
              />
              <p>
                {local('退款合计', 'Refund total')} {total > 0 ? money(total) : '—'}
              </p>
            </>
          )}
          {manager && <Reason value={reason} set={explain} />}
          {card && <ScenarioPicker value={scenario} select={select} />}
          <div className="row">
            <button className="secondary" onClick={() => reset()}>
              {t('取消')}
            </button>
            <button className="primary" disabled={invalid} onClick={() => void submit()}>
              {t('确认')} · {actionName(action)}
            </button>
          </div>
        </div>
      )}
    </fieldset>
  )
}

export function Operation({
  op,
  state,
  api,
  tipsOnly = false,
}: {
  op: M7Op
  state: State
  api?: Store
  tipsOnly?: boolean
}) {
  const orders = state.orders.filter((o) => op.orderIds.includes(o.id))
  return (
    <article className="m7-op">
      <div className="row">
        <b>
          {op.method === 'cash' ? t('现金') : local('模拟卡款', 'Simulated card')} ·{' '}
          {actionName(op.action)} · {orders.map((o) => t(orderLabel(o))).join(' / ')}
        </b>
        <b className={op.status === 'succeeded' ? 'online' : 'warning'}>
          {statusName(op.status)} · {signed(op.amount)}
        </b>
      </div>
      <small>
        {stamp(op.at, state.store.zone)} · {staffLabel(state, op.actor)} · {op.deviceId}
      </small>
      <details>
        <summary>
          {local('查看流水', 'Transaction details')} · {op.paymentId.slice(0, 8)}
        </summary>
        <p>
          {t('原终端')} {op.terminal}
        </p>
        <p>
          {local('付款号', 'Payment ID')} {op.paymentId}
        </p>
        <p>
          {local('操作号', 'Operation ID')} {op.id}
        </p>
        {op.shares.map((s) => (
          <p key={s.billId}>
            {t('账单')} {s.billId} · {local('本金', 'Principal')} {money(s.principal)}
          </p>
        ))}
        <small>
          {t('营业日')} {op.dayId} {op.reason}{' '}
          {op.approvedBy && ' · ' + t('批准人') + ' ' + staffLabel(state, op.approvedBy)}
        </small>
      </details>
      {op.method === 'cash' && op.action === 'charge' && (
        <p>
          {t('交入现金')} {money(op.tendered)} · {t('找零')} {money(op.change)}
        </p>
      )}
      {op.tip !== null && (
        <p>
          {actionName('tip')} {money(op.tip)}
        </p>
      )}

      {api && op.action === 'charge' && (
        <Adjustment
          api={api}
          charge={op}
          tipsOnly={tipsOnly}
          key={api.state!.m7!.ops.filter((o) => o.paymentId === op.paymentId).length}
        />
      )}
      {!tipsOnly && api && state.m7?.simulation && op.status === 'pending' && !op.resolution && (
        <ReviewPayment api={api} op={op} />
      )}
    </article>
  )
}
export function tipsDue(state: State) {
  const ops = state.m7?.ops ?? []
  const day = state.days.find((d) => !d.closed)
  if (!day) return []
  return closingIssues(ops).filter((o) => {
    if (
      o.action !== 'charge' ||
      o.method !== 'card' ||
      o.status !== 'succeeded' ||
      o.dayId !== day.id ||
      o.legacy
    )
      return false
    const history = paymentHistory(ops, o.paymentId)
    return !history.busy && !history.refunds.length
  })
}
export function PaymentCenter({
  api,
  close,
  tipsOnly = false,
}: {
  api: Store
  close: () => void
  tipsOnly?: boolean
}) {
  const state = api.state!
  const m = state.m7!
  const [search, filter] = useState('')
  const [only, set] = useState(false)
  const issues = closingIssues(m.ops)
  const shown = (tipsOnly ? tipsDue(state) : only ? issues : m.ops).filter((o) =>
    [
      o.id,
      o.paymentId,
      o.settlementId,
      o.deviceId,
      ...o.orderIds,
      ...o.shares.map((s) => s.billId),
    ].some((id) => id?.includes(search.trim())),
  )
  return (
    <Modal
      title={tipsOnly ? local('待补小费', 'Tips due') : local('收款管理', 'Payments')}
      api={api}
      close={close}
    >
      <div className="m7 collection">
        {m.simulation && <small className="warning">{local('模拟支付', 'Simulated payments')}</small>}
        <div className="row">
          <input
            type="search"
            placeholder={local('付款号、操作号或账单号', 'Payment, operation or bill ID')}
            aria-label={local('查询付款', 'Find payments')}
            value={search}
            onChange={(e) => filter(e.target.value)}
          />
          <label hidden={tipsOnly}>
            <input type="checkbox" checked={only} onChange={(e) => set(e.target.checked)} />
            {local('仅待查及待补小费', 'Only pending and tips due')} · {issues.length}
          </label>
        </div>
        {!shown.length && <small>{local('暂无匹配流水', 'No matching transactions')}</small>}
        {shown.reverse().map((op) => (
          <Operation key={op.id} op={op} state={state} api={api} tipsOnly={tipsOnly} />
        ))}
      </div>
    </Modal>
  )
}

export function PaymentSummary({ totals, simulation }: { totals: M7Totals; simulation: boolean }) {
  return (
    <div className="m7-summary">
      {simulation && <strong className="warning">{local('模拟支付', 'Simulated payments')}</strong>}
      {(
        [
          [local('现金本金', 'Cash principal'), totals.cash],
          [local('卡款本金', 'Card principal'), totals.card],
          [local('小费变动', 'Tip changes'), totals.tips],
          [t('交入现金'), totals.tendered],
          [t('找零'), totals.change],
          [actionName('void'), totals.voids],
          [actionName('refund'), totals.refunds],
          [t('净收'), totals.net],
        ] as const
      ).map(([label, n]) => (
        <div key={label}>
          <small>{label}</small>
          <h3>{signed(n)}</h3>
        </div>
      ))}
    </div>
  )
}
