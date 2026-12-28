import { Approval, modeLabels, type Authorization } from './Approval.tsx'
import { useState } from 'react'
import { Check, Trash2 } from 'lucide-react'
import type { OrderView, PortionView } from '@dinehalo/contracts'
import { price, type Offer } from '@dinehalo/pricing'
import { money, Modal } from './ui.tsx'
import type { Store } from './api.ts'

export function seatLabel(seat: number | null) {
  return seat === null ? '全桌共享' : seat + ' 号座'
}

export function Seats({
  count,
  value,
  select,
}: {
  count: number
  value: number | null
  select: (seat: number | null) => void
}) {
  return (
    <div className="seats" role="group" aria-label="菜品归属">
      {Array.from({ length: count + 1 }, (_, n) => n || null).map((seat) => (
        <button key={seat ?? 'shared'} aria-pressed={value === seat} onClick={() => select(seat)}>
          {seatLabel(seat)}
        </button>
      ))}
    </div>
  )
}

type Selection = Record<string, string>
export function Choices({
  offer,
  selected,
  select,
}: {
  offer: Offer
  selected: Selection
  select: (s: Selection) => void
}) {
  return (
    <>
      {offer.groups.map((g) => (
        <div className="my-4" key={g.id}>
          <div className="row mb-2">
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
    </>
  )
}

export function PortionEditor({
  order,
  portionId,
  version,
  seats,
  api,
  close,
}: {
  order: OrderView
  portionId: string
  version: number
  seats: number
  api: Store
  close: () => void
}) {
  const index = order.portions.findIndex((p) => p.id === portionId)
  const line: PortionView = order.portions[index]!
  const [seatNo, setSeat] = useState(line.seatNo)
  const [selected, select] = useState<Selection>(() =>
    Object.fromEntries(line.choices.map((o) => [o.group, o.id])),
  )
  const [removing, setRemoving] = useState(false)
  const [review, setReview] = useState(false)
  const mode = api.state!.store.approvalMode
  const sent = line.status === 'sent'
  const stale = order.version !== version || line.status === 'cancelled'
  const changed = line.choices.some((o) => selected[o.group] !== o.id)
  const choices = Object.values(selected)
  const updated = !stale && changed && line.offer ? price(line.offer, choices, line.taxBps) : line
  const total = updated.total
  const delta = total - line.total
  const disabled = api.busy || api.offline || !!api.uncertain
  async function save(authorization: Authorization = {}) {
    if (stale || disabled) return
    const ref = { orderId: order.id, dayId: order.dayId, version, portionId }
    const receipt = await api.submit(
      removing
        ? { ...ref, kind: 'cancelPortion', ...authorization }
        : {
            ...ref,
            kind: 'editPortion',
            ...authorization,
            seatNo,
            ...(changed ? { choices } : {}),
          },
    )
    if (receipt) close()
  }
  return (
    <Modal title={order.tableId + ' · 第 ' + (index + 1) + ' 份 · ' + line.zh} close={close} api={api}>
      {stale && !api.uncertain && !api.busy && (
        <div className="review mt-3">
          {!api.error && <p role="alert">订单已更新，请关闭后核对再编辑。</p>}
          <p className="font-semibold my-3">
            最新记录 ·{' '}
            {line.status === 'cancelled'
              ? '已撤销'
              : line.status === 'sent'
                ? '已送厨 · ' + seatLabel(line.seatNo)
                : seatLabel(line.seatNo)}{' '}
            · {line.choices.map((o) => o.zh).join(' / ')} · {money(line.total)}
          </p>
          <button className="secondary" onClick={close}>
            返回订单核对
          </button>
        </div>
      )}
      {line.status === 'cancelled' || (stale && (review || removing)) ? null : sent &&
        (review || removing) ? (
        <Approval
          action={removing ? '退菜' : '改配'}
          mode={mode}
          required={mode === 'strict' || (mode === 'tiered' && (removing || delta < 0))}
          canRestock={line.canRestock}
          disabled={disabled || stale}
          back={() => {
            setRemoving(false)
            setReview(false)
          }}
          submit={save}
        >
          <p>
            {seatLabel(line.seatNo)}
            {!removing && line.seatNo !== seatNo ? ' → ' + seatLabel(seatNo) : ''} · {line.zh} ·{' '}
            {line.choices.map((o) => o.zh).join(' / ')} {money(line.total)}
          </p>
          {removing ? (
            <p className="warning mt-2">将发送撤销票，扣除 {money(line.total)}。</p>
          ) : (
            <>
              <p className="mt-2 font-semibold">
                {line.choices
                  .map((o, i) =>
                    o.id === updated.choices[i]?.id ? null : o.zh + ' → ' + updated.choices[i]?.zh,
                  )
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <p>只发送改菜票，其他部分不重做。</p>
            </>
          )}
          <div className="row mt-2">
            <b>正式应收</b>
            <b>
              {money(order.check!.due)} → {money(order.check!.due + (removing ? -line.total : delta))}
            </b>
          </div>
        </Approval>
      ) : removing ? (
        <div className="my-5">
          <h3>撤销这份未送菜品？</h3>
          <p className="py-4">
            {seatLabel(line.seatNo)} · {line.zh} {line.choices.map((o) => o.zh).join(' / ')} ·{' '}
            {money(line.total)}
          </p>
          <div className="row">
            <button className="secondary" onClick={() => setRemoving(false)}>
              返回编辑
            </button>
            <button className="danger" disabled={disabled || stale} onClick={() => void save()}>
              确认撤销此份
            </button>
          </div>
        </div>
      ) : (
        <>
          <small>
            {line.en} ·{' '}
            {sent
              ? '已送厨 · ' + modeLabels[mode] + '模式'
              : line.heldAt
                ? '暂缓中 · 修改后仍暂缓'
                : '未送厨'}
          </small>
          <fieldset className="my-4" disabled={disabled || stale}>
            <Seats count={seats} value={seatNo} select={setSeat} />
            {line.offer ? (
              <Choices offer={line.offer} selected={selected} select={select} />
            ) : (
              <p className="warning py-4">无法核实原菜单，请核对原价。仅可改座或撤销。</p>
            )}
          </fieldset>
          {!stale && (
            <div className="row py-4">
              <span>
                原价 {money(line.total)} ·{' '}
                {delta === 0 ? '价格不变' : (delta > 0 ? '增加 ' : '减少 ') + money(Math.abs(delta))}
              </span>
              <h2>{money(total)}</h2>
            </div>
          )}
          {!sent && !line.heldAt && !stale && (changed || seatNo !== line.seatNo) && (
            <small>如需暂缓，请先保存修改。</small>
          )}
          <div className="row">
            <button
              className="warning px-2"
              disabled={disabled || stale}
              onClick={() => setRemoving(true)}
            >
              <Trash2 size={18} />
              {sent ? '退菜' : '撤销此份'}
            </button>
            {!sent && !line.heldAt && (
              <button
                className="secondary"
                disabled={disabled || stale || changed || seatNo !== line.seatNo}
                onClick={async () => {
                  if (
                    await api.submit({
                      kind: 'holdPortion',
                      dayId: order.dayId,
                      orderId: order.id,
                      version,
                      portionId,
                    })
                  )
                    close()
                }}
              >
                暂缓送厨
              </button>
            )}
            <button
              className="primary"
              disabled={disabled || stale || (!changed && seatNo === line.seatNo)}
              onClick={() => (sent && changed ? setReview(true) : void save())}
            >
              {sent && changed ? '核对改配' : '保存修改'}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
