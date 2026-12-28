import { Approval } from './Approval.tsx'
import { useState } from 'react'
import { ArrowLeft, ChefHat, Banknote, Plus, Pencil } from 'lucide-react'
import type { OrderView, State } from '@dinehalo/contracts'
import { price, type Offer } from '@dinehalo/pricing'
import { money, Modal, useNav, HoldTime, HoldSummary } from './ui.tsx'
import type { Store } from './api.ts'
import { Seats, Choices, PortionEditor, seatLabel } from './PortionEditor.tsx'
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
          const editable = edit && !cancelled && selection
          const ready = line.status === 'unsent' && !line.heldAt
          const content = (
            <>
              <span className="row">
                <b>
                  {i + 1} · {line.zh}
                </b>
                <b className={cancelled ? 'line-through' : ''}>{money(line.total)}</b>
              </span>
              <small>{line.en}</small>
              <span className="options">
                {line.choices.map((o) => o.zh + (o.extra ? ' +' + money(o.extra) : '')).join(' · ')}
              </span>
              {line.tax > 0 && <small>含税 {money(line.tax)}</small>}
              {line.heldAt && (
                <span className="hold-time">
                  已暂缓 <HoldTime since={line.heldAt} />
                </span>
              )}
              <span className="row mt-2">
                <span className="badge">{seatLabel(line.seatNo)}</span>
                {editable ? (
                  <span className="edit-link">
                    <Pencil size={15} />
                    {line.status === 'sent' ? '已送厨 · 改退' : '编辑'}
                  </span>
                ) : (
                  <small>{cancelled ? '已撤销' : line.status === 'sent' ? '已送厨' : '未送厨'}</small>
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
                    aria-label={'送出第 ' + (i + 1) + ' 份'}
                    checked={selection.ids.includes(line.id)}
                    onChange={() => selection.toggle(line.id)}
                  />
                </label>
              )}
              <button
                className="line"
                aria-label={'编辑第 ' + (i + 1) + ' 份'}
                onClick={() => edit?.(line.id)}
              >
                {content}
              </button>
              {line.heldAt && (
                <div className="hold-actions">
                  <button
                    className="secondary"
                    aria-label={'恢复第 ' + (i + 1) + ' 份'}
                    onClick={() => selection.resume(line.id)}
                  >
                    恢复到待送
                  </button>
                  <button
                    className="primary"
                    aria-label={'立即叫起第 ' + (i + 1) + ' 份'}
                    onClick={() => selection.fire(line.id)}
                  >
                    立即叫起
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
export function Order({ order, state, api, notify }: Props) {
  const [offer, setOffer] = useState<Offer>()
  const [seatNo, setSeat] = useState<number | null>(null)
  const [editing, setEditing] = useState<{ portionId: string; version: number }>()
  const [confirmation, setConfirmation] = useState<{
    kind: 'send' | 'firePortion' | 'cash' | 'cancelDraft' | 'cancelSent'
    ids?: string[]
    version: number
  }>()
  const dialog = confirmation?.kind
  const sending = dialog === 'send' || dialog === 'firePortion'
  const stale = confirmation && confirmation.version !== order.version
  const seats = state.tables.find((t) => t.id === order.tableId)!.seats
  const count = order.portions.filter((p) => p.status !== 'cancelled').length
  const [cash, setCash] = useState('')
  const go = useNav((s) => s.go)
  const [excluded, setExcluded] = useState<string[]>([])
  const ready = order.portions.filter((p) => p.status === 'unsent' && !p.heldAt)
  const selected = ready.filter((p) => !excluded.includes(p.id)).map((p) => p.id)
  const toggle = (id: string) =>
    setExcluded((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]))
  const batch = order.portions.filter((p) => confirmation?.ids?.includes(p.id))
  const stock = new Map(state.stock.map((s) => [s.code, s]))
  const poolSizes = Map.groupBy(state.stock, (s) => s.poolId)
  function availability(code: string) {
    const item = stock.get(code)
    if (!item) return '未配置'
    if (!item.remaining) return '售罄'
    const shared = (poolSizes.get(item.poolId)?.length ?? 0) > 1
    return (shared ? '共享余 ' : '余 ') + item.remaining + ' 份'
  }
  const waiting = order.unsentCount > 0
  const hasBill = !!order.check
  const ref = { dayId: order.dayId, orderId: order.id, version: order.version }
  const disabled = api.busy || api.offline || !!api.uncertain
  const [dollars = '0', fraction = ''] = cash.split('.')
  const tendered = Number(dollars) * 100 + Number(fraction.padEnd(2, '0'))
  const due = order.check?.due ?? 0
  const nextBatch =
    state.tasks.reduce((n, task) => (task.orderId === order.id ? Math.max(n, task.batchNo) : n), 0) + 1
  async function add(item: Offer, choices: string[]) {
    const result = await api.submit({
      ...ref,
      kind: 'add',
      seatNo,
      code: item.code,
      revision: item.revision,
      choices,
    })
    if (result) setOffer(undefined)
  }
  async function confirm() {
    if (stale) return
    if (dialog === 'cancelDraft') {
      if (await api.submit({ ...ref, kind: 'cancelDraft' })) {
        notify(order.tableId + ' 未送订单已撤销')
        go('floor')
      }
    } else if (dialog === 'firePortion') {
      const portionId = confirmation?.ids?.[0]
      if (portionId && (await api.submit({ ...ref, kind: 'firePortion', portionId })))
        setConfirmation(undefined)
    } else if (dialog === 'send') {
      if (
        confirmation?.ids &&
        (await api.submit({ ...ref, kind: 'send', portionIds: confirmation.ids }))
      ) {
        setConfirmation(undefined)
        setExcluded([])
      }
    } else if (dialog === 'cash' && order.check && !waiting) {
      const result = await api.submit({ ...ref, kind: 'cash', checkId: order.check.id, tendered })
      if (result) {
        notify(order.tableId + ' 已结清 · 收到 ' + money(tendered) + ' · 找零 ' + money(result.change!))
        go('floor')
      }
    }
  }
  return (
    <div className="split">
      <section className="workspace">
        <div className="row">
          <button className="secondary" onClick={() => go('floor')}>
            <ArrowLeft size={20} />
            桌台
          </button>
          <h1>{order.tableId} · 堂食</h1>
          {hasBill ? (
            <button className="secondary" onClick={() => go('kitchen')}>
              <ChefHat size={18} />
              查看厨房任务
            </button>
          ) : (
            <span className="badge">点餐中</span>
          )}
        </div>
        <div className="mt-5">
          <Seats count={seats} value={seatNo} select={setSeat} />
        </div>
        <div className="area row">
          <span>全部菜品</span>
          <small>{hasBill ? '可继续加菜' : '套餐需先选配'} · 送厨时扣减余量</small>
        </div>
        <div className="menu">
          {state.menu.map((o) => (
            <button
              className="dish"
              key={o.code}
              disabled={!stock.get(o.code)?.remaining}
              onClick={() => {
                api.clear()
                if (o.groups.length) setOffer(o)
                else void add(o, [])
              }}
            >
              <span className="row w-full">
                <b>{o.code}</b>
                <Plus size={18} />
              </span>
              <h3>{o.zh}</h3>
              <small>{o.en}</small>
              <span className="row w-full mt-auto pt-2">
                <span className="text-lg">{money(o.base)}</span>
                <small>{availability(o.code)}</small>
              </span>
            </button>
          ))}
        </div>
      </section>
      <aside className="order-panel">
        <div className="row">
          <h2>订单明细</h2>
          <small>
            共 {count} 份 · 未送 {order.unsentCount}
          </small>
        </div>
        <HoldSummary order={order} />
        {ready.length > 0 && (
          <div className="row batch-bar">
            <b>本批选中 {selected.length} 份</b>
            <button
              onClick={() => setExcluded(selected.length === ready.length ? ready.map((p) => p.id) : [])}
            >
              {selected.length === ready.length ? '取消全选' : '全选未送'}
            </button>
          </div>
        )}
        <div className="grow min-h-0 overflow-auto">
          {!count && (
            <>
              <p className="muted py-6">
                {hasBill ? '已全部退菜，桌台保留。可继续点菜或经经理批准关桌。' : '从左侧选择菜品'}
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
                    notify(order.tableId + ' 空桌已撤销')
                    go('floor')
                  }
                }}
              >
                {hasBill
                  ? '撤销已送订单并关桌'
                  : order.portions.length
                    ? '撤销未送订单并关桌'
                    : '撤销空桌'}
              </button>
            </>
          )}
          <Lines
            order={order}
            selection={{
              ids: selected,
              toggle,
              resume: (portionId) => void api.submit({ ...ref, kind: 'resumePortion', portionId }),
              fire: (id) => {
                api.clear()
                setConfirmation({ kind: 'firePortion', version: order.version, ids: [id] })
              },
            }}
            edit={(portionId) => {
              api.clear()
              setEditing({ portionId, version: order.version })
            }}
          />
        </div>
        <div className="totals">
          <div className="row">
            <strong>预计总额</strong>
            <h1>{money(order.total)}</h1>
          </div>
          <div className="row">
            <span>正式应收</span>
            <b>{money(due)}</b>
          </div>
        </div>
        {waiting && hasBill && <small className="warning">未送菜品须先送厨或撤销才能结账</small>}
        <div className="order-actions">
          {(waiting || !hasBill) && (
            <button
              className="primary"
              disabled={!selected.length}
              onClick={() => {
                api.clear()
                setConfirmation({ kind: 'send', version: order.version, ids: selected })
              }}
            >
              <ChefHat size={20} />
              提交厨房
            </button>
          )}
          {hasBill && (
            <button
              className={waiting ? 'secondary' : 'primary'}
              disabled={waiting || !count || due <= 0}
              onClick={() => {
                api.clear()
                setConfirmation({ kind: 'cash', version: order.version })
              }}
            >
              <Banknote size={20} />
              现金结账
            </button>
          )}
        </div>
      </aside>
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
          offer={offer}
          api={api}
          tax={state.store.taxBps}
          add={add}
          close={() => setOffer(undefined)}
        />
      )}
      {dialog === 'cancelSent' && (
        <Modal
          api={api}
          title={'撤销已送订单 · ' + order.tableId}
          close={() => setConfirmation(undefined)}
        >
          {stale && <div role="alert">订单已更新，请关闭后重新核对。</div>}
          <Approval
            mode={state.store.approvalMode}
            action="关桌"
            required
            disabled={disabled || !!stale}
            back={() => setConfirmation(undefined)}
            submit={async (authorization) => {
              if (await api.submit({ ...ref, kind: 'cancelSent', ...authorization })) {
                notify(order.tableId + ' 已撤销订单并关桌')
                go('floor')
              }
            }}
          >
            全部菜品已撤销。将关闭原账单并释放桌台，不产生收款或额外返还。
          </Approval>
        </Modal>
      )}
      {dialog && dialog !== 'cancelSent' && (
        <Modal
          api={api}
          title={
            dialog === 'cancelDraft'
              ? '撤销未送订单 · ' + order.tableId
              : sending
                ? order.tableId +
                  (dialog === 'send' ? ' · 确认送厨 · 第 ' : ' · 立即叫起 · 第 ') +
                  nextBatch +
                  ' 批'
                : '现金结账 · ' + order.tableId
          }
          close={() => setConfirmation(undefined)}
        >
          {stale && !api.uncertain && !api.busy && (
            <div role="alert">订单已更新，请关闭后重新核对。</div>
          )}
          {dialog === 'cancelDraft' ? (
            <p className="py-6">全部菜品均已撤销。确认释放桌台并保留撤销记录？</p>
          ) : sending ? (
            <div className="my-5">
              <Lines order={order} only={batch.map((p) => p.id)} />
              <div className="row mt-4">
                <span>本批 {batch.length} 份</span>
                <b>{money(batch.reduce((n, p) => n + p.total, 0))}</b>
              </div>
              <p className="muted mt-2">仅送出以上菜品，未连接打印机。</p>
            </div>
          ) : (
            <>
              <div className="row py-4">
                <h3>应收</h3>
                <h1>{money(due)}</h1>
              </div>
              <label className="row">
                收到现金（USD）
                <input
                  aria-label="收到现金"
                  className="cash"
                  autoFocus
                  inputMode="decimal"
                  value={cash}
                  onChange={(e) => {
                    if (/^\d{0,6}(\.\d{0,2})?$/.test(e.target.value)) setCash(e.target.value)
                  }}
                />
              </label>
              <div className="grid grid-cols-4 gap-3 py-4">
                {[money(due).slice(1), '30', '50', '100'].map((v, i) => (
                  <button className="secondary" key={i} onClick={() => setCash(v)}>
                    {i ? '$' + v : '正好'}
                  </button>
                ))}
              </div>
              <div className="row py-5">
                <h3>找零</h3>
                <h1>{tendered >= due ? money(tendered - due) : cash ? '现金不足' : '—'}</h1>
              </div>
            </>
          )}
          <button
            className="primary w-full"
            disabled={
              disabled ||
              stale ||
              (dialog === 'cash' ? waiting || tendered < due : sending && !batch.length)
            }
            onClick={() => void confirm()}
          >
            {dialog === 'cancelDraft'
              ? '确认关桌'
              : dialog === 'send'
                ? '确认提交'
                : dialog === 'firePortion'
                  ? '确认叫起'
                  : '确认收款'}
          </button>
        </Modal>
      )}
    </div>
  )
}
function Options({
  offer,
  api,
  close,
  add,
  tax,
}: {
  offer: Offer
  api: Store
  close: () => void
  add: (o: Offer, choices: string[]) => Promise<void>
  tax: number
}) {
  const [selected, select] = useState(() =>
    Object.fromEntries(offer.groups.map((g) => [g.id, g.defaultId ?? ''])),
  )
  const ids = Object.values(selected)
  const ready = ids.every(Boolean)
  const quote = ready ? price(offer, ids, tax) : null
  return (
    <Modal title={offer.code + ' · ' + offer.zh} api={api} close={close}>
      <small>{offer.en}</small>
      <Choices offer={offer} selected={selected} select={select} />
      <button
        disabled={!ready || api.busy || api.offline || !!api.uncertain}
        className="primary w-full"
        onClick={() => void add(offer, ids)}
      >
        {quote ? '加入订单 · ' + money(quote.total) : '请选择汤品'}
      </button>
    </Modal>
  )
}
