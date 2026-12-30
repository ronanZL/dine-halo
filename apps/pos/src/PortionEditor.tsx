import { t as translate } from './translate.ts'
import { dishName, primaryName, secondaryName } from './preferences.ts'
import { Approval, modeLabels, type Authorization } from './Approval.tsx'
import { useDraft } from './identity/Station.tsx'
import { useState } from 'react'
import { Check, Trash2 } from 'lucide-react'
import type { OrderView, PortionView } from '@dinehalo/contracts'
import { discounted, price, type Offer, type PriceSnapshot } from '@dinehalo/pricing'
import { orderLabel, money, Modal } from './ui.tsx'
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
    <div className="seats" role="group" aria-label={translate('菜品归属')}>
      {Array.from({ length: count + 1 }, (_, n) => n || null).map((seat) => (
        <button key={seat ?? 'shared'} aria-pressed={value === seat} onClick={() => select(seat)}>
          {translate(seatLabel(seat))}
        </button>
      ))}
    </div>
  )
}

type Selection = Record<string, string>
export function Choices({
  offer,
  locked = false,
  selected,
  select,
}: {
  offer: Offer
  locked?: boolean
  selected: Selection
  select: (s: Selection) => void
}) {
  return (
    <>
      {offer.groups.map((g, i) => (
        <div className={offer.family ? 'pair-group' : 'my-4'} key={g.id}>
          <div className="row mb-2">
            <h3>
              {g.id.startsWith('g')
                ? g.zh.replace(' · 最多 ', translate(' · 最多 ')).replace(/ 份$/, translate(' 份'))
                : translate(g.zh)}
            </h3>
            <small>
              {translate(g.options.some((o) => o.id.endsWith('-none')) ? '可选' : '必选 1 项')}
            </small>
          </div>
          <div className="flex flex-wrap gap-3">
            {g.options.map((o) => (
              <button
                className="choice"
                disabled={
                  offer.retained?.includes(Math.floor(i / 2) + 1) ||
                  o.blocked ||
                  (locked && g.id.startsWith('main'))
                }
                aria-label={offer.family ? primaryName(o) + ' · ' + g.id.slice(-1) : undefined}
                aria-pressed={selected[g.id] === o.id}
                key={o.id}
                onClick={() =>
                  select({
                    ...selected,
                    [g.id]: o.id,
                    ...(g.id.startsWith('main') && selected[g.id] !== o.id
                      ? { ['method' + g.id.slice(-1)]: '' }
                      : {}),
                  })
                }
              >
                <span>
                  {selected[g.id] === o.id && <Check className="inline" size={18} />} {primaryName(o)}{' '}
                  {o.extra ? '+' + money(o.extra) : ''}
                </span>
                <small>
                  {secondaryName(o)}
                  {translate(o.blocked ? ' · 暂停' : '')}
                </small>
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
  const [seatNo, setSeat] = useDraft('editSeat', line.seatNo)
  const [selected, select] = useDraft<Selection>('edits', () =>
    Object.fromEntries(line.choices.map((o) => [o.group, o.id])),
  )
  const [removing, setRemoving] = useState(false)
  const [reviewedReturn, reviewReturn] = useState(false)
  const finalReturn =
    removing &&
    !!order.splitPaid &&
    line.status === 'sent' &&
    order.unsentCount === 0 &&
    order.check?.due === line.total
  const [approved, setApproved] = useState(false)
  const assisting = !!order.server && order.server !== api.actor
  const [review, setReview] = useState(false)
  const mode = api.state!.store.approvalMode
  const sent = line.status === 'sent'
  const paid = !!line.paid
  const stale = order.version !== version || line.status === 'cancelled'
  const changed = line.choices.some((o) => selected[o.group] !== o.id)
  const choices = Object.values(selected)
  const family = !!line.offer?.family
  const [swap, setSwap] = useState(false)
  const [kitchen, setKitchen] = useState<('unused' | 'keep' | 'redo' | '')[]>(['', ''])
  let updated = line as PriceSnapshot
  let invalid = false
  try {
    if (!stale && changed && line.offer)
      updated = discounted(price(line.offer, choices, line.taxBps), line.deal)
  } catch {
    invalid = true
  }
  const total = updated.total
  const delta = total - line.total
  const disabled = api.busy || api.offline || !!api.uncertain
  async function save(authorization: Authorization = {}) {
    if (stale || disabled) return
    const ref = { orderId: order.id, dayId: order.dayId, version, portionId }
    const receipt = await api.submit(
      removing
        ? {
            ...ref,
            kind: 'cancelPortion',
            ...authorization,
            ...(sent && family ? { swap, kitchen: kitchen.filter((k) => k !== '') } : {}),
          }
        : {
            ...ref,
            kind: 'editPortion',
            ...authorization,
            seatNo,
            ...(changed ? { choices, ...(updated.paths ? { paths: updated.paths } : {}) } : {}),
          },
      false,
      {
        manager:
          (removing && (swap || assisting)) ||
          (sent &&
            (changed || removing) &&
            (mode === 'strict' || (mode === 'tiered' && (removing || delta < 0)))),
        amount:
          (sent ? (order.check?.due ?? order.total) : order.total) + (removing ? -line.total : delta),
      },
    )
    if (receipt) close()
  }
  return (
    <Modal
      title={translate(orderLabel(order) + ' · 第 ' + (index + 1) + ' 份 · ') + dishName(line)}
      close={() => {
        if (order.mode && changed && !stale && !window.confirm(translate('放弃未保存的选配？'))) return
        close()
      }}
      api={api}
    >
      {stale && !api.uncertain && !api.busy && (
        <div className="review mt-3">
          {!api.error && <p role="alert">{translate('订单已更新，请关闭后核对再编辑。')}</p>}
          <p className="font-semibold my-3">
            {translate('最新记录 ·')}{' '}
            {translate(
              line.status === 'cancelled'
                ? '已撤销'
                : line.status === 'sent'
                  ? '已送厨 · ' + (order.mode ? orderLabel(order) : seatLabel(line.seatNo))
                  : order.mode
                    ? orderLabel(order)
                    : seatLabel(line.seatNo),
            )}{' '}
            · {line.choices.map(primaryName).join(' / ')} · {money(line.total)}
          </p>
          <button className="secondary" onClick={close}>
            {translate('返回订单核对')}
          </button>
        </div>
      )}
      {line.status === 'cancelled' || (stale && (review || removing)) ? null : sent &&
        (review || removing) ? (
        <Approval
          action={removing ? '退菜' : '改配'}
          mode={mode}
          required={
            (removing && (swap || assisting)) ||
            mode === 'strict' ||
            (mode === 'tiered' && (removing || delta < 0))
          }
          units={line.units ?? 1}
          family={family}
          canRestock={line.canRestock && (!family || kitchen.every((k) => k === 'unused'))}
          disabled={disabled || stale || (family && removing && kitchen.includes(''))}
          reviewed={!finalReturn || reviewedReturn}
          back={() => {
            setRemoving(false)
            reviewReturn(false)
            setReview(false)
          }}
          submit={save}
        >
          <p>
            {translate(order.mode ? orderLabel(order) : seatLabel(line.seatNo))}
            {translate(!removing && line.seatNo !== seatNo ? ' → ' + seatLabel(seatNo) : '')} ·{' '}
            {dishName(line)} · {line.choices.map(primaryName).join(' / ')} {money(line.total)}
          </p>
          {finalReturn && (
            <div className="my-3">
              <p>
                {translate('有效销售')} {money(order.splitPaid!)} · {translate('实收')}{' '}
                {money(order.splitPaid!)}
              </p>
              <p>
                {translate('退菜')} {money(line.total)} · {translate('剩余未付')} {money(0)}
              </p>
              <label className="flex items-center gap-3 py-2 cursor-pointer">
                <input
                  className="size-6 accent-teal-700"
                  type="checkbox"
                  checked={reviewedReturn}
                  onChange={(e) => reviewReturn(e.target.checked)}
                />
                {translate('已核对实收与退菜')}
              </label>
            </div>
          )}
          {family && removing && (
            <>
              <p>
                {translate(swap ? '换菜将整套撤销，随后按新价重新录入。' : '请逐道核实厨房制作状态。')}{' '}
                {translate('当前套餐起价')}{' '}
                {money(api.state!.menu.find((o) => o.code === line.code)?.base ?? 0)}
              </p>
              {kitchen.map((k, i) => (
                <label key={i}>
                  {translate('主菜')} {i + 1}
                  <select
                    className="swap-select"
                    value={k}
                    onChange={(e) =>
                      setKitchen(kitchen.map((v, j) => (i === j ? (e.target.value as typeof k) : v)))
                    }
                  >
                    <option value="">{translate('待核实')}</option>
                    <option value="unused">{translate('未制作')}</option>
                    <option value="redo">{translate(swap ? '已做 · 确认重做' : '已制作')}</option>
                    {swap && <option value="keep">{translate('已做 · 保留')}</option>}
                  </select>
                </label>
              ))}
            </>
          )}
          {removing ? (
            <p className="warning mt-2">
              {translate('将发送撤销票，扣除')} {money(line.total)}。
            </p>
          ) : (
            <>
              <p className="mt-2 font-semibold">
                {line.choices
                  .map((o, i) =>
                    o.id === updated.choices[i]?.id
                      ? null
                      : primaryName(o) +
                        ' → ' +
                        (updated.choices[i] ? primaryName(updated.choices[i]) : '—'),
                  )
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <p>{translate('只发送改菜票，其他部分不重做。')}</p>
            </>
          )}
          <div className="row mt-2">
            <b>{translate('正式应收')}</b>
            <b>
              {money(order.check!.due)} → {money(order.check!.due + (removing ? -line.total : delta))}
            </b>
          </div>
        </Approval>
      ) : removing ? (
        <div className="my-5">
          <h3>{translate('撤销这份未送菜品？')}</h3>
          <p className="py-4">
            {translate(order.mode ? orderLabel(order) : seatLabel(line.seatNo))} · {dishName(line)}{' '}
            {line.choices.map(primaryName).join(' / ')} · {money(line.total)}
          </p>
          {assisting && !api.station && (
            <label>
              <input
                type="checkbox"
                checked={approved}
                onChange={(e) => setApproved(e.target.checked)}
              />
              {translate('演示经理批准')}
            </label>
          )}
          <div className="row">
            <button
              className="secondary"
              onClick={() => {
                setRemoving(false)
                setApproved(false)
              }}
            >
              {translate('返回编辑')}
            </button>
            <button
              className="danger"
              disabled={disabled || stale || (assisting && !api.station && !approved)}
              onClick={() => void save(assisting && !api.station ? { approvedBy: 'Demo Chen' } : {})}
            >
              {translate('确认撤销此份')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <small>
            {secondaryName(line) && secondaryName(line) + ' · '}
            {translate(
              sent
                ? '已送厨 · ' + modeLabels[mode] + '模式'
                : line.heldAt
                  ? '暂缓中 · 修改后仍暂缓'
                  : '未送厨',
            )}
          </small>
          <fieldset className="my-4" disabled={disabled || stale}>
            {!!seats && !paid && <Seats count={seats} value={seatNo} select={setSeat} />}
            {paid && <p className="warning">{translate('部分已付，仅可等价改配')}</p>}
            {line.offer ? (
              <Choices locked={sent} offer={line.offer} selected={selected} select={select} />
            ) : (
              <p className="warning py-4">{translate('无法核实原菜单，请核对原价。仅可改座或撤销。')}</p>
            )}
          </fieldset>
          {!stale && (
            <div className="row py-4">
              <span>
                {translate('原价')} {money(line.total)} ·{' '}
                {translate(
                  delta === 0 ? '价格不变' : (delta > 0 ? '增加 ' : '减少 ') + money(Math.abs(delta)),
                )}
              </span>
              <h2>{translate(invalid ? '请重新选择做法或核对优惠' : money(total))}</h2>
            </div>
          )}
          {!sent && !line.heldAt && !stale && (changed || seatNo !== line.seatNo) && (
            <small>{translate('如需暂缓，请先保存修改。')}</small>
          )}
          <div className="row">
            <button
              className="warning px-2"
              disabled={disabled || stale || paid}
              onClick={() => {
                setSwap(false)
                setKitchen(['', ''])
                setRemoving(true)
              }}
            >
              <Trash2 size={18} />
              {translate(sent ? '退菜' : '撤销此份')}
            </button>
            {sent && family && !paid && (
              <button
                className="secondary"
                onClick={() => {
                  setSwap(true)
                  setKitchen(['', ''])
                  setRemoving(true)
                }}
              >
                {translate('换主菜')}
              </button>
            )}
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
                {translate('暂缓送厨')}
              </button>
            )}
            <button
              className="primary"
              disabled={
                disabled ||
                stale ||
                invalid ||
                (paid && delta !== 0) ||
                (!changed && seatNo === line.seatNo)
              }
              onClick={() => (sent && changed ? setReview(true) : void save())}
            >
              {translate(sent && changed ? '核对改配' : '保存修改')}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
