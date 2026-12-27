import { useState } from 'react'
import { ArrowLeft, ChefHat, Banknote, Plus, Check } from 'lucide-react'
import type { OrderView, State } from '@dinehalo/contracts'
import { price, type Offer } from '@dinehalo/pricing'
import { money, Modal, useNav } from './ui.tsx'
import type { Store } from './api.ts'
type Props = { order: OrderView; state: State; api: Store; notify: (message: string) => void }
export function Lines({ order }: { order: OrderView }) {
  return (
    <>
      {order.portions.map((line, i) => (
        <div className="line" key={line.id}>
          <div className="row">
            <b>
              {i + 1} · {line.zh}
            </b>
            <b>{money(line.total)}</b>
          </div>
          <small>{line.en}</small>
          <div>{line.choices.map((o) => o.zh + (o.extra ? ' +' + money(o.extra) : '')).join(' · ')}</div>
          {line.tax > 0 && <small>含税 {money(line.tax)}</small>}
        </div>
      ))}
    </>
  )
}
export function Order({ order, state, api, notify }: Props) {
  const [offer, setOffer] = useState<Offer>()
  const [dialog, setDialog] = useState<'send' | 'cash'>()
  const [cash, setCash] = useState('')
  const go = useNav((s) => s.go)
  const draft = order.status === 'draft'
  const ref = { dayId: order.dayId, orderId: order.id, version: order.version }
  const disabled = api.busy || api.offline || !!api.uncertain
  const [dollars = '0', fraction = ''] = cash.split('.')
  const tendered = Number(dollars) * 100 + Number(fraction.padEnd(2, '0'))
  const due = order.check?.due ?? order.total
  async function add(item: Offer, choices: string[]) {
    const result = await api.submit({
      ...ref,
      kind: 'add',
      code: item.code,
      revision: item.revision,
      choices,
    })
    if (result) setOffer(undefined)
  }
  async function confirm() {
    if (dialog === 'send') {
      if (await api.submit({ ...ref, kind: 'send' })) setDialog(undefined)
    } else if (order.check) {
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
          <span className="badge">{draft ? '点餐中' : '已送厨'}</span>
        </div>
        <div className="area row">
          <span>全部菜品</span>
          <small>{draft ? '套餐需先选配' : '本单已送厨，请核对账单'}</small>
        </div>
        <div className="menu">
          {state.menu.map((o) => (
            <button
              className="dish"
              key={o.code}
              disabled={!draft}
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
              <span className="mt-auto pt-3 text-lg">{money(o.base)}</span>
            </button>
          ))}
        </div>
        {!draft && (
          <button className="secondary mt-5" onClick={() => go('kitchen')}>
            <ChefHat />
            查看厨房任务
          </button>
        )}
      </section>
      <aside>
        <div className="row">
          <h2>{draft ? '订单明细' : '结算账单'}</h2>
          <small>共 {order.portions.length} 份</small>
        </div>
        <div className="grow overflow-auto">
          {!order.portions.length && (
            <>
              <p className="muted py-6">从左侧选择菜品</p>
              <button
                className="secondary"
                onClick={async () => {
                  if (await api.submit({ ...ref, kind: 'cancelEmpty' })) {
                    notify(order.tableId + ' 空桌已撤销')
                    go('floor')
                  }
                }}
              >
                撤销空桌
              </button>
            </>
          )}
          <Lines order={order} />
        </div>
        {!draft && <p className="badge">厨房任务已创建 · 待处理</p>}
        <div className="row">
          <strong>应收合计</strong>
          <h1>{money(due)}</h1>
        </div>
        <button
          className="primary"
          disabled={!order.portions.length}
          onClick={() => {
            api.clear()
            setDialog(draft ? 'send' : 'cash')
          }}
        >
          {draft ? (
            <>
              <ChefHat />
              提交厨房
            </>
          ) : (
            <>
              <Banknote />
              现金结账
            </>
          )}
        </button>
      </aside>
      {offer && draft && (
        <Options
          offer={offer}
          api={api}
          tax={state.store.taxBps}
          add={add}
          close={() => setOffer(undefined)}
        />
      )}
      {dialog && (
        <Modal
          api={api}
          title={dialog === 'send' ? '确认送厨 · ' + order.tableId : '现金结账 · ' + order.tableId}
          close={() => setDialog(undefined)}
        >
          {dialog === 'send' ? (
            <div className="my-5">
              <Lines order={order} />
              <p className="muted mt-4">将创建 {order.portions.length} 个待处理任务，未连接打印机。</p>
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
            disabled={disabled || (dialog === 'cash' ? tendered < due : draft === false)}
            onClick={() => void confirm()}
          >
            {dialog === 'send' ? '确认提交' : '确认收款'}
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
      {offer.groups.map((g) => (
        <div className="my-6" key={g.id}>
          <div className="row mb-3">
            <h3>{g.zh}</h3>
            <small>必选 1 项</small>
          </div>
          <div className="flex gap-3">
            {g.options.map((o) => (
              <button
                className="choice"
                aria-pressed={selected[g.id] === o.id}
                key={o.id}
                onClick={() => select({ ...selected, [g.id]: o.id })}
              >
                <span>
                  {selected[g.id] === o.id && <Check className="inline" size={18} />} {o.zh}{' '}
                  {o.extra ? '+' + money(o.extra) : ''}
                </span>
                <small>{o.en}</small>
              </button>
            ))}
          </div>
        </div>
      ))}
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
