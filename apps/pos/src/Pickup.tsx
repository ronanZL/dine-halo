import { t as translate } from './translate.ts'
import { useState, useEffect } from 'react'
import { CalendarPlus, Clock3, Search, ShoppingBag, CheckCircle2 } from 'lucide-react'
import type { State, OrderView, Collection } from '@dinehalo/contracts'
import { stamp, dishName, dateText } from './preferences.ts'
import type { Store } from './api.ts'
import { orderLabel, useNav, Modal, money } from './ui.tsx'
import { displayDue } from './Reservation.tsx'
import { ContactButton, usePhoneSearch } from './Contact.tsx'
import './pickup.css'

type Bag = OrderView & { collection: Collection & { queued: string } }
type Step = 'cash' | 'collect' | 'ready' | 'undo'
const steps = { cash: '到店收款', collect: '确认交付', ready: '标记备好', undo: '撤回备好' }
const confirmText = { cash: '确认收款', collect: '确认已取餐', ready: '确认备好', undo: '确认撤回' }
function identity(c: Collection) {
  return [
    translate(c.source === 'phone' ? '电话' : '柜台'),
    c.name || translate('现场打包'),
    c.tail ? '(***) ***-' + c.tail : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
function Contents({ order }: { order: OrderView }) {
  return (
    <div className="bag-lines">
      <small>
        {translate('餐品 ·')} {order.portions.filter((p) => p.status !== 'cancelled').length}{' '}
        {translate('份')}
      </small>
      {order.portions
        .filter((p) => p.status !== 'cancelled')
        .map((p) => (
          <p key={p.id}>
            <b>{dishName(p)}</b> {p.choices.map(dishName).join(' / ')} {p.note}{' '}
            {translate(p.status === 'unsent' && (p.heldAt ? ' · 暂缓' : ' · 未送'))}
          </p>
        ))}
    </div>
  )
}
function Confirm({
  order,
  version,
  step,
  api,
  close,
  notify,
}: {
  order: OrderView
  version: number
  step: Step
  api: Store
  close: () => void
  notify: (t: string) => void
}) {
  const [value, set] = useState('')
  const c = order.collection!
  const stale = order.version !== version
  const due = order.check?.due ?? 0
  const [dollars = '0', fraction = ''] = value.split('.')
  const tendered = /^\d{1,6}(\.\d{0,2})?$/.test(value)
    ? Number(dollars) * 100 + Number(fraction.padEnd(2, '0'))
    : 0
  const disabled =
    stale ||
    api.busy ||
    api.offline ||
    !!api.uncertain ||
    (step === 'undo' && !value.trim()) ||
    (step === 'cash' && (!due || tendered < due))
  async function submit() {
    if (disabled) return
    const ref = { orderId: order.id, dayId: order.dayId, version }
    const result = await api.submit(
      step === 'cash'
        ? {
            ...ref,
            kind: 'cash',
            checkId: order.check!.id,
            tendered,
            ...(order.check?.version
              ? { expectedCheck: { version: order.check.version, due: order.check.due } }
              : {}),
          }
        : { ...ref, kind: 'pickup', step, ...(step === 'undo' ? { reason: value.trim() } : {}) },
    )
    if (result) {
      notify(
        orderLabel(order) +
          ' · ' +
          (step === 'cash'
            ? '已付款 · 找零 ' + money(result.change!)
            : step === 'collect'
              ? '已取餐'
              : step === 'ready'
                ? '已备好'
                : '已撤回备好'),
      )
      close()
    }
  }
  return (
    <Modal title={translate(orderLabel(order) + ' · ' + steps[step])} api={api} close={close}>
      <div className="booking break-all">
        <p>
          {identity(c)} · {displayDue(c)} {c.zone} {translate('· 批次')} {order.dayId.slice(0, 6)}
        </p>
        <Contents order={order} />
        {step === 'cash' ? (
          <>
            <label>
              {translate('应收')} {money(due)} {translate('· 收到现金（USD）')}
              <input
                aria-label={translate('收到现金')}
                inputMode="decimal"
                value={value}
                onChange={(e) => {
                  if (/^\d{0,6}(\.\d{0,2})?$/.test(e.target.value)) set(e.target.value)
                }}
              />
            </label>
            <div className="row">
              <button className="secondary" onClick={() => set((due / 100).toFixed(2))}>
                {translate('正好')}
              </button>
              <b>{translate(tendered >= due ? '找零 ' + money(tendered - due) : '现金不足')}</b>
            </div>
          </>
        ) : step === 'undo' ? (
          <label>
            {translate('撤回原因')}
            <input maxLength={160} value={value} onChange={(e) => set(e.target.value)} />
          </label>
        ) : (
          <p>
            {translate(
              step === 'collect'
                ? '已付 ' + money(due) + '，请核对号码、取餐人和全部餐品。确认后不能重复交付。'
                : '请确认所有有效菜品均已制作完毕并打包。',
            )}
          </p>
        )}
        {stale && !api.busy && !api.uncertain && (
          <p role="alert">{translate('订单已更新，请返回取餐台重新核对。')}</p>
        )}
        <div className="row">
          <button className="secondary" disabled={api.busy} onClick={close}>
            {translate('取消')}
          </button>
          <button className="primary" disabled={disabled} onClick={() => void submit()}>
            {translate(confirmText[step])}
          </button>
        </div>
      </div>
    </Modal>
  )
}
export function Pickup({
  api,
  state,
  notify,
}: {
  api: Store
  state: State
  notify: (t: string) => void
}) {
  const go = useNav((s) => s.go)
  const [masked, mask] = useState(false)
  const [q, search] = useState('')
  const [source, setSource] = useState('')
  const [paid, setPaid] = useState('')
  const [ready, setReady] = useState('')
  const [pending, ask] = useState<{ id: string; version: number; step: Step }>()
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 15000)
    return () => clearInterval(id)
  }, [])
  const day = state.days.find((d) => !d.closed)
  const active = state.orders.find((o) => o.id === pending?.id)
  const bags = state.orders.filter(
    (o): o is Bag => !!o.collection?.queued && !o.collection.collected && o.status !== 'cancelled',
  )
  const when = (o: Bag) => o.collection.due ?? o.collection.queued
  const term = q.trim().toLowerCase().replace(/^#/, '')
  const exact = usePhoneSearch(q, api)
  const shown = bags
    .filter((o) => {
      const c = o.collection
      return (
        (!source || source === c.source) &&
        (!paid || paid === (o.payment ? 'paid' : 'due')) &&
        (!ready || ready === (c.ready ? 'ready' : 'waiting')) &&
        (exact
          ? exact.ids.includes(o.id)
          : !term ||
            Number(term) === o.pickup ||
            c.name?.toLowerCase().includes(term) ||
            c.tail === term)
      )
    })
    .sort((a, b) => when(a).localeCompare(when(b)) || a.pickup! - b.pickup!)
  if (!state.capabilities?.pickup)
    return (
      <section className="workspace">
        <h1>{translate('取餐台')}</h1>
        <p className="warning mt-5">
          {translate('门店核心服务不支持预约和取餐。请升级并重启服务，刷新收银终端。')}
        </p>
      </section>
    )
  return (
    <section className="workspace h-full pickup-board">
      <div className="row">
        <div className="flex items-center gap-4">
          <h1>{translate('取餐台')}</h1>
          <span className="badge">
            {translate('待取')} {bags.length} {translate('单')}
          </span>
          <span className="muted">
            {translate('已备好')} {bags.filter((o) => o.collection.ready).length} {translate('单')}
          </span>
        </div>
        <button className="primary" disabled={!day} onClick={() => go('book')}>
          <CalendarPlus size={20} />
          {translate('新建自取单')}
        </button>
      </div>
      {!day && <p className="warning">{translate('请先开启营业日再建单。仍可处理已付未取订单。')}</p>}
      <div className="pickup-filters">
        <label>
          <Search size={18} />
          <input
            type="search"
            aria-label={translate('搜索取餐')}
            placeholder={translate('取餐号、姓名、完整电话或尾号')}
            autoComplete="off"
            value={masked && exact ? '(***) ***-' + q.replace(/\D/g, '').slice(-4) : q}
            onBlur={() => mask(true)}
            onFocus={(e) => {
              if (masked && exact) e.target.select()
            }}
            onChange={(e) => {
              mask(false)
              search(e.target.value.includes('*') ? '' : e.target.value)
            }}
          />
        </label>
        <select
          aria-label={translate('订单来源')}
          value={source}
          onChange={(e) => setSource(e.target.value)}
        >
          <option value="">{translate('全部来源')}</option>
          <option value="counter">{translate('柜台')}</option>
          <option value="phone">{translate('电话')}</option>
        </select>
        <select
          aria-label={translate('付款状态')}
          value={paid}
          onChange={(e) => setPaid(e.target.value)}
        >
          <option value="">{translate('全部付款状态')}</option>
          <option value="paid">{translate('已付款')}</option>
          <option value="due">{translate('未付款')}</option>
        </select>
        <select
          aria-label={translate('备餐状态')}
          value={ready}
          onChange={(e) => setReady(e.target.value)}
        >
          <option value="">{translate('全部备餐状态')}</option>
          <option value="waiting">{translate('待制作')}</option>
          <option value="ready">{translate('已备好')}</option>
        </select>
      </div>
      <div className="row muted mb-4">
        <span>
          {translate('共')} {shown.length} {translate('单 · 按预计取餐时间排序')}
        </span>
        <span>
          {translate('门店时区')} · {state.store.zone}
        </span>
      </div>
      {exact?.hint && <p role="status">{translate(exact.hint)}</p>}
      {!exact?.hint && !shown.length && (
        <div className="pickup-empty">
          <ShoppingBag size={36} />
          <h2>{translate(bags.length ? '没有匹配的订单' : '暂无待取餐品')}</h2>
          <p>
            {translate(
              bags.length
                ? '请核对取餐号、姓名和筛选条件。'
                : '外带和预约自取单送厨后会在这里显示。已交付订单可在订单历史中查看。',
            )}
          </p>
        </div>
      )}
      <div className="bag-grid">
        {shown.map((o) => {
          const c = o.collection
          const overdue = c.due && Date.parse(c.due) < now
          const blocked = o.unsentCount
            ? '请先送出或撤销未送菜品'
            : state.catalog.swaps.some((s) => s.order_id === o.id && !s.replacement)
              ? '请先处理换菜'
              : !o.portions.some((p) => p.status === 'sent')
                ? '请续点或撤单'
                : ''
          const act = (step: Step) => {
            api.clear()
            ask({ id: o.id, version: o.version, step })
          }
          return (
            <article className={'pickup-card' + (c.ready ? ' packed' : '')} key={o.id}>
              <div className="row">
                <h2>{translate(orderLabel(o))}</h2>
                <span className={c.ready ? 'badge' : 'badge neutral'}>
                  {translate(c.ready ? '已备好' : '待制作')}
                </span>
              </div>
              <p className="font-semibold">{identity(c)}</p>
              <p className={overdue ? 'warning' : 'muted'}>
                <Clock3 size={16} className="inline" />{' '}
                {translate(c.due ? '预计 ' + displayDue(c) : '送厨 ' + stamp(c.queued, c.zone))} {c.zone}{' '}
                {translate(overdue && ' · 已逾时')}
              </p>
              <small>
                {translate('营业日')} {dateText(state.days.find((d) => d.id === o.dayId)?.date ?? '')} ·{' '}
                {o.dayId.slice(0, 6)} {translate(o.dayId !== day?.id && ' · 历史批次')}
              </small>
              <ContactButton api={api} order={o} urgent={!!overdue} />
              <Contents order={o} />
              <div className="row mt-auto">
                <b className={o.payment ? 'online' : 'warning'}>
                  {translate(o.payment ? '已付款' : '未付款')} · {money(o.total)}
                </b>
                {!o.payment && (
                  <button className="online" onClick={() => go('floor', o.id)}>
                    {translate('继续点单')}
                  </button>
                )}
              </div>
              <small>
                {translate(
                  blocked ||
                    (!c.ready
                      ? '备好且付清后可交付'
                      : !o.payment
                        ? '请先收款再交付'
                        : '请核对取餐号和菜品'),
                )}
              </small>
              <div className="bag-actions">
                {c.ready ? (
                  <button className="secondary" onClick={() => act('undo')}>
                    {translate('撤回备好')}
                  </button>
                ) : (
                  <button className="secondary" disabled={!!blocked} onClick={() => act('ready')}>
                    {translate('标记备好')}
                  </button>
                )}
                {!o.payment && (
                  <button
                    className="secondary"
                    disabled={!!blocked || !o.check?.due}
                    onClick={() => act('cash')}
                  >
                    {translate('到店收款')}
                  </button>
                )}
                <button
                  className="primary"
                  disabled={!!blocked || !c.ready || !o.payment}
                  onClick={() => act('collect')}
                >
                  <CheckCircle2 size={16} />
                  {translate('确认交付')}
                </button>
              </div>
            </article>
          )
        })}
      </div>
      {pending && active?.collection && (
        <Confirm
          api={api}
          order={active}
          step={pending.step}
          version={pending.version}
          close={() => ask(undefined)}
          notify={notify}
        />
      )}
    </section>
  )
}
