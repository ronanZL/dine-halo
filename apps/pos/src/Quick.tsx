import { stamp } from './preferences.ts'
import { t as translate } from './translate.ts'
import { useDraft } from './identity/Station.tsx'
import { useEffect, useState } from 'react'
import { localMinute } from '@dinehalo/domain-primitives'
import { ReservationForm, displayDue } from './Reservation.tsx'
import { ArrowLeft, ShoppingBag, Utensils, CalendarClock } from 'lucide-react'
import type { Reservation, State, QuickMode, OrderView } from '@dinehalo/contracts'
import { selectionPaths, type Offer } from '@dinehalo/pricing'
import type { Store } from './api.ts'
import { activeOrder, money, orderLabel, time, useNav, Modal } from './ui.tsx'
import { DishGrid, Options } from './Dishes.tsx'

function Modes({
  mode,
  choose,
  book,
  booked,
}: {
  mode: QuickMode
  choose: (v: QuickMode) => void
  book: (() => void) | undefined
  booked: boolean
}) {
  return (
    <div className="quick-modes flex gap-2" role="group" aria-label={translate('用餐方式')}>
      {(['toGo', 'eatIn'] as const).map((v) => (
        <button
          key={v}
          className={!booked && mode === v ? 'primary' : 'secondary'}
          aria-pressed={!booked && mode === v}
          onClick={() => choose(v)}
        >
          {v === 'toGo' ? (
            <>
              <ShoppingBag size={19} />
              {translate('外带 To Go')}
            </>
          ) : (
            <>
              <Utensils size={19} />
              {translate('店内 Eat In')}
            </>
          )}
        </button>
      ))}
      <button
        className={booked ? 'primary' : 'secondary'}
        disabled={!book}
        onClick={book}
        aria-pressed={booked}
      >
        <CalendarClock size={19} />
        {translate('自取 Pick Up')}
      </button>
    </div>
  )
}
export function ModeSwitch({ order, api }: { order: OrderView; api: Store }) {
  const [pending, setPending] = useState<{ mode: QuickMode; version: number }>()
  const [editing, setEditing] = useState(false)
  const c = order.collection
  const booking =
    c?.name && c.due
      ? {
          name: c.name,
          due: localMinute(new Date(c.due), c.zone),
          source: c.source,
          ...(c.tail ? { tail: c.tail } : {}),
        }
      : undefined
  if (!order.mode) return null
  const tax = order.portions.reduce((n, p) => n + (p.status === 'cancelled' ? 0 : p.tax), 0)
  const stale = pending && pending.version !== order.version
  return (
    <>
      {order.check ? (
        <span className="badge">
          {translate(order.mode === 'toGo' ? '打包带走' : '店内用餐')}{' '}
          {translate('· 已送厨，用餐方式已锁定')}
        </span>
      ) : (
        <Modes
          booked={!!booking}
          book={
            api.state?.capabilities?.pickup
              ? () => {
                  api.clear()
                  setEditing(true)
                }
              : undefined
          }
          mode={order.mode}
          choose={(mode) => {
            if (mode !== order.mode || booking) {
              api.clear()
              setPending({ mode, version: order.version })
            }
          }}
        />
      )}
      {booking && (
        <div className="booking-summary">
          {booking.name} · {translate(booking.source === 'phone' ? '电话' : '柜台')}{' '}
          {translate('· 预计')} {displayDue(c!)} {booking.tail && ' · (***) ***-' + booking.tail}
          {!order.check && <button onClick={() => setEditing(true)}>{translate('修改预约')}</button>}
        </div>
      )}
      {editing && (
        <ReservationForm
          api={api}
          order={order}
          initial={booking}
          close={() => setEditing(false)}
          save={async (reservation) => {
            if (
              await api.submit({
                kind: 'changeMode',
                orderId: order.id,
                dayId: order.dayId,
                version: order.version,
                mode: 'toGo',
                reservation,
              })
            )
              setEditing(false)
          }}
        />
      )}
      {pending && (
        <Modal
          title={translate(orderLabel(order) + ' · 切换用餐方式')}
          api={api}
          close={() => setPending(undefined)}
        >
          <p className="my-4">
            {translate(
              booking
                ? '将清除预约资料，改为' + (pending.mode === 'toGo' ? '现场外带' : '店内用餐')
                : pending.mode === 'toGo'
                  ? '店内用餐 → 外带打包'
                  : '外带打包 → 店内用餐',
            )}{' '}
            {translate('· 保留取餐号、菜品和做法')}
          </p>
          <p>
            {translate('包装费 $0.00 · 税额')} {money(tax)} {translate('· 总额')} {money(order.total)}{' '}
            {translate('· 差额 $0.00')}
          </p>
          {stale && <p role="alert">{translate('订单已更新，请关闭后核对。')}</p>}
          <div className="row mt-5">
            <button className="secondary" disabled={api.busy} onClick={() => setPending(undefined)}>
              {translate('取消')}
            </button>
            <button
              className="primary"
              disabled={!!stale || api.busy || api.offline || !!api.uncertain}
              onClick={async () => {
                if (
                  await api.submit({
                    kind: 'changeMode',
                    dayId: order.dayId,
                    orderId: order.id,
                    version: pending.version,
                    mode: pending.mode,
                  })
                )
                  setPending(undefined)
              }}
            >
              {translate('确认切换')}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
export function Quick({
  dayId,
  state,
  api,
  startBooking,
}: {
  dayId: string
  state: State
  api: Store
  startBooking: boolean
}) {
  const [editing, setEditing] = useDraft('quickEditing', startBooking)
  const [booking, setBooking] = useDraft<Reservation | undefined>('booking', undefined)
  const leave = () => !booking || window.confirm(translate('离开将放弃未建单的预约资料，是否继续？'))

  useEffect(() => {
    if (!booking) return
    const guard = () => window.confirm(translate('离开将放弃未建单的预约资料，是否继续？'))
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    useNav.setState({ guard })
    window.addEventListener('beforeunload', warn)
    return () => {
      useNav.setState({ guard: undefined })
      window.removeEventListener('beforeunload', warn)
    }
  }, [booking])
  const [mode, choose] = useDraft<QuickMode>('quickMode', 'toGo')
  const [offer, setOffer] = useDraft<Offer | undefined>('offer', undefined)
  const [query, search] = useState('')
  const go = useNav((s) => s.go)
  const open = state.orders.filter((o) => o.dayId === dayId && o.mode && activeOrder(o))
  const found = open.filter((o) => !query || o.pickup === Number(query))
  async function save(item: Offer, choices: string[], note = '') {
    const r = await api.submit({
      kind: 'quick',
      ...(booking ? { reservation: booking } : {}),
      dayId,
      mode,
      code: item.code,
      revision: item.revision,
      choices,
      ...(item.basis ? { basis: item.basis, paths: selectionPaths(item, choices), note } : {}),
    })
    if (r) go('floor', r.entityId)
  }
  return (
    <div className="split">
      <section className="workspace">
        <div className="row quick-head">
          <button
            className="secondary"
            onClick={() => {
              if (leave()) go('floor')
            }}
          >
            <ArrowLeft size={18} />
            {translate('桌台')}
          </button>
          <h1>{translate('快单')}</h1>
          <Modes
            mode={mode}
            choose={(v) => {
              if (leave()) {
                setBooking(undefined)
                choose(v)
              }
            }}
            booked={!!booking}
            book={
              state.capabilities?.pickup
                ? () => {
                    api.clear()
                    setEditing(true)
                  }
                : undefined
            }
          />
        </div>
        {!state.capabilities?.pickup && (
          <p className="warning mt-3">{translate('门店核心服务尚不支持预约，请升级服务后刷新。')}</p>
        )}
        {editing && (
          <ReservationForm
            initial={booking}
            api={api}
            close={() => {
              setEditing(false)
              if (startBooking && !booking) go('pickup')
            }}
            save={(r) => {
              choose('toGo')
              setBooking(r)
              setEditing(false)
            }}
          />
        )}
        {booking ? (
          <div className="booking-summary">
            {booking.name} · {translate(booking.source === 'phone' ? '电话' : '柜台')} ·{' '}
            {stamp(booking.due + 'Z', 'UTC')} {translate('· 首份入单后发号')}{' '}
            <button onClick={() => setEditing(true)}>{translate('修改预约')}</button>
          </div>
        ) : (
          <p className="mt-5 muted">
            {translate(mode === 'toGo' ? '外带打包' : '店内用餐，无需选桌')}{' '}
            {translate('· 加入第一份菜后生成取餐号')}
          </p>
        )}
        <DishGrid
          state={state}
          api={api}
          hasBill={false}
          pick={(o) => {
            if (o.groups.length) setOffer(o)
            else void save(o, [])
          }}
        />
      </section>
      <aside>
        <div className="row">
          <h2>{translate('未结快单')}</h2>
          <span className="badge">
            {open.length} {translate('单')}
          </span>
        </div>
        <input
          className="finder w-full"
          aria-label={translate('查找未结快单')}
          placeholder={translate('输入取餐号续点')}
          inputMode="numeric"
          value={query}
          onChange={(e) => search(e.target.value.trim())}
        />
        {!found.length && (
          <p className="muted">
            {translate(
              query ? '未找到该号码，请核对取餐号或查看订单历史。' : '暂无未结快单。请从左侧选择菜品。',
            )}
          </p>
        )}
        {found.map((o) => (
          <button
            key={o.id}
            className="secondary shrink-0 flex-col items-start py-3"
            aria-label={translate('续点 ' + orderLabel(o))}
            onClick={() => {
              if (leave()) go('floor', o.id)
            }}
          >
            <span className="row w-full">
              <b>{translate(orderLabel(o))}</b>
              {money(o.total)}
            </span>
            <small>
              {time(o.created, state.store.zone)} ·{' '}
              {translate(
                o.unsentCount ? '未送 ' + o.unsentCount + ' 份' : o.check ? '已送厨' : '待点餐',
              )}{' '}
              {translate('·\n              继续处理')}
            </small>
          </button>
        ))}
      </aside>
      {offer && (
        <Options
          guard
          offer={offer}
          api={api}
          tax={offer.tax ?? state.store.taxBps}
          add={save}
          close={() => setOffer(undefined)}
        />
      )}
    </div>
  )
}
