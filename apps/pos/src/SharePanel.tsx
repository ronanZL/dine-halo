import { useState } from 'react'
import { allocateShares, type ShareRule, type ShareTarget } from '@dinehalo/pricing'
import type { State } from '@dinehalo/contracts'
import { money } from './ui.tsx'
import { t as translate } from './translate.ts'
import { primaryName } from './preferences.ts'
import type { Row, Bill } from './Split.tsx'

type Method = ShareRule['method']
export const shareMethods: Record<Method, string> = {
  people: '全桌均分',
  selected: '指定人员均分',
  equal: '指定账单均分',
  single: '一人全付',
  percent: '按比例',
  weights: '按份额',
  amounts: '自定义金额',
  remainder: '先指定金额',
}
const basic: Method[] = ['people', 'selected', 'equal', 'single']
const advanced: Method[] = ['percent', 'weights', 'amounts', 'remainder']
const fields: Partial<Record<Method, string>> = {
  people: '人数',
  selected: '人数',
  percent: '比例',
  weights: '份额',
  amounts: '金额',
}
function decimal(input: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(input)) return 0
  const [units, fraction = ''] = input.split('.')
  return Number(units) * 100 + Number(fraction.padEnd(2, '0'))
}
function integer(input: string) {
  return /^\d+$/.test(input) ? Number(input) : 0
}
function title(index: number) {
  return translate('第 ' + (index + 1) + ' 账')
}
function attempt(rows: Row[], rule: ShareRule) {
  try {
    return allocateShares(
      rows.map((r) => r.amount),
      rule,
    )
  } catch {
    return undefined
  }
}

export function SharePanel({
  rows,
  bills,
  rules,
  state,
  selected,
  orderIds,
  apply,
  cancel,
  locked,
  stale,
}: {
  rows: Row[]
  bills: Bill[]
  rules: ShareRule[]
  state: State
  selected: string[]
  orderIds: string[]
  apply: (bills: Bill[], rules: ShareRule[]) => void
  cancel: () => void
  locked: boolean
  stale: boolean
}) {
  const guests =
    state.dining?.sessions.reduce(
      (sum, s) => sum + (s.orderId && orderIds.includes(s.orderId) ? (s.guests ?? 0) : 0),
      0,
    ) ?? 0
  const initial = selected.length ? '选中菜品' : orderIds.length > 1 ? '跨桌共同账单' : '整桌'
  const [scope, setScope] = useState(initial)
  const [source, setSource] = useState(0)
  const [count, setCount] = useState(
    String(selected.length && bills.length > 1 ? bills.length : guests || bills.length || 2),
  )
  const [method, choose] = useState<Method>('people')
  const [more, expand] = useState(false)
  const [values, setValues] = useState<Record<number, string>>({})
  const [single, one] = useState(0)
  const [excluded, exclude] = useState<number[]>([])
  const [fixed, setFixed] = useState('')
  const [manual, adjust] = useState<number[]>()
  const [offset, page] = useState(0)
  const [seats, assign] = useState<Record<string, number>>({})
  const n = integer(count)
  const indices = Array.from({ length: n > 0 && n <= 1000 ? n : 0 }, (_, i) => i)
  const ids =
    scope === '选中菜品'
      ? selected
      : scope === '指定账单'
        ? [
            ...(bills[source]?.portionIds ?? []),
            ...rules
              .filter((r) => r.targets.some((t) => t.bill === source))
              .flatMap((r) => r.portionIds),
          ]
        : rows.map((r) => r.p.id)
  const included = rows.filter((r) => ids.includes(r.p.id))
  const amount = included.reduce((sum, r) => sum + r.amount.total, 0)
  const touched = rules.filter((r) => r.portionIds.some((id) => ids.includes(id)))
  const partial = touched.some(
    (r) =>
      r.portionIds.some((id) => !ids.includes(id)) ||
      (scope === '指定账单' && r.targets.some((t) => t.bill !== source)),
  )
  const active = indices.filter((i) =>
    method === 'single' ? i === single : method === 'remainder' || !excluded.includes(i),
  )
  const byPerson = method === 'people' || method === 'selected'
  const field = fields[method]
  const value = (i: number) => values[i] ?? (byPerson || method === 'weights' ? '1' : '')
  const targetSeats = (i: number) => Object.keys(seats).filter((s) => seats[s] === i)
  const targets: ShareTarget[] = active.map((bill, i) => {
    if (byPerson)
      return {
        bill,
        value: integer(value(bill)),
        ...(targetSeats(bill).length ? { seats: targetSeats(bill) } : {}),
      }
    if (method === 'weights') return { bill, value: integer(value(bill)) }
    if (method === 'percent' || method === 'amounts') return { bill, value: decimal(value(bill)) }
    if (method === 'remainder' && !i) return { bill, value: decimal(fixed) }
    return { bill }
  })
  const rule: ShareRule = { method, portionIds: included.map((r) => r.p.id), targets }
  const base =
    !partial &&
    ids.length &&
    targets.length &&
    targets.every((t) => t.value === undefined || (t.value > 0 && t.value <= 2147483647))
      ? attempt(included, rule)
      : undefined
  const preview = manual && base ? attempt(included, { ...rule, extras: manual }) : base
  const piecesByBill = Map.groupBy(preview?.pieces ?? [], (p) => p.bill)
  const extrasByBill = Map.groupBy(preview?.extras ?? [], (n) => n)
  const extras = manual ?? base?.extras ?? []
  const start = offset < extras.length ? offset : 0
  const availableSeats = [
    ...new Set(
      state.orders
        .filter((o) => orderIds.includes(o.id))
        .flatMap((o) => {
          const table = state.tables.find((t) => t.id === o.tableId)
          const current = Array.from({ length: table?.seats ?? 0 }, (_, i) => o.tableId + ':' + (i + 1))
          return [
            ...current,
            ...o.portions.flatMap((p) =>
              p.seatNo ? [(p.originTableId ?? o.tableId) + ':' + p.seatNo] : [],
            ),
          ]
        }),
    ),
  ]
  function save() {
    if (!preview || locked) return
    const nextRules = [...rules.filter((r) => !touched.includes(r)), { ...rule, extras: preview.extras }]
    const visible = new Set(nextRules.flatMap((r) => r.targets.map((t) => t.bill)))
    const first = Math.max(0, ...bills.map((b) => b.number)) + 1
    const next = Array.from({ length: Math.max(bills.length, n) }, (_, i) => {
      const bill = bills[i] ?? { name: '', number: first + i - bills.length, portionIds: [] }
      return { ...bill, portionIds: bill.portionIds.filter((id) => !ids.includes(id)) }
    })
    const keep = next
      .map((b, i) =>
        b.portionIds.length ||
        visible.has(i) ||
        (bills[i]?.portionIds.length === 0 && !rules.some((r) => r.targets.some((t) => t.bill === i)))
          ? i
          : -1,
      )
      .filter((i) => i >= 0)
    const remap = new Map(keep.map((id, i) => [id, i]))
    apply(
      keep.map((i) => next[i]!),
      nextRules.map((r) => ({
        ...r,
        targets: r.targets.map((t) => ({ ...t, bill: remap.get(t.bill)! })),
        ...(r.extras ? { extras: r.extras.map((i) => remap.get(i)!) } : {}),
      })),
    )
  }
  const switchMethod = (m: Method) => (
    <button
      key={m}
      aria-pressed={method === m}
      onClick={() => {
        choose(m)
        setValues({})
        adjust(undefined)
        exclude([])
        assign({})
      }}
    >
      {translate(shareMethods[m])}
    </button>
  )
  return (
    <div className="billing share-panel">
      <div className="billing-tools">
        <label>
          {translate('分摊范围')}
          <select
            aria-label={translate('分摊范围')}
            value={scope}
            onChange={(e) => {
              setScope(e.target.value)
              adjust(undefined)
            }}
          >
            {['整桌', '指定账单', '选中菜品', '剩余未付', '跨桌共同账单'].map((s) => (
              <option
                value={s}
                key={s}
                disabled={
                  (s === '跨桌共同账单' && orderIds.length < 2) ||
                  (s === '选中菜品' && !selected.length) ||
                  (s === '指定账单' && !bills.length)
                }
              >
                {translate(s)}
              </option>
            ))}
          </select>
        </label>
        {scope === '指定账单' && (
          <label>
            {translate('来源账单')}
            <select
              aria-label={translate('来源账单')}
              value={source}
              onChange={(e) => {
                setSource(Number(e.target.value))
                adjust(undefined)
              }}
            >
              {bills.map((b, i) => (
                <option value={i} key={i}>
                  {translate('账单')} {b.number}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {translate('付款人数')}
          <input
            inputMode="numeric"
            aria-label={translate('付款人数')}
            value={count}
            onChange={(e) => {
              setCount(e.target.value)
              adjust(undefined)
              one(0)
              exclude([])
              assign({})
            }}
          />
        </label>
        <strong>
          {included.length} {translate('份')} · {money(amount)}
        </strong>
      </div>
      <div className="billing-tools">
        {basic.map(switchMethod)}
        <button aria-expanded={more} onClick={() => expand(!more)}>
          {translate('高级分摊')}
        </button>
      </div>
      {(more || advanced.includes(method)) && (
        <div className="billing-tools">{advanced.map(switchMethod)}</div>
      )}
      {method === 'remainder' && (
        <label>
          {translate('指定金额')} $
          <input
            aria-label={translate('指定金额')}
            inputMode="decimal"
            value={fixed}
            onChange={(e) => {
              setFixed(e.target.value)
              adjust(undefined)
            }}
          />
        </label>
      )}
      {method === 'single' && (
        <label>
          {translate('承担账单')}
          <select
            aria-label={translate('承担账单')}
            value={single}
            onChange={(e) => one(Number(e.target.value))}
          >
            {indices.map((i) => (
              <option key={i} value={i}>
                {title(i)}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="share-grid">
        <section>
          <h3>{translate('分摊明细')}</h3>
          {included.map(({ p, label, amount }) => (
            <div key={p.id} className="share-row">
              <div className="row">
                <span>
                  {label} · {primaryName(p)}
                </span>
                <b>{money(amount.total)}</b>
              </div>
              <small>
                {translate('折前')} {money(amount.subtotal)} · {translate('优惠')}{' '}
                {money(amount.discount)} · {translate('税额')} {money(amount.tax)}
              </small>
            </div>
          ))}
          {byPerson && availableSeats.length > 0 && (
            <>
              <h3>{translate('参与座位')}</h3>
              {availableSeats.map((seat) => (
                <label key={seat}>
                  {seat}
                  <select
                    aria-label={seat}
                    value={seats[seat] ?? -1}
                    onChange={(e) => assign({ ...seats, [seat]: Number(e.target.value) })}
                  >
                    <option value={-1}>—</option>
                    {active.map((i) => (
                      <option key={i} value={i}>
                        {title(i)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </>
          )}
        </section>
        <section>
          {indices.map((i) => {
            const pieces = piecesByBill.get(i) ?? []
            const extra = extrasByBill.get(i)?.length ?? 0
            return (
              <div className="share-row" key={i}>
                <div className="row">
                  <label>
                    {method !== 'single' && method !== 'remainder' && (
                      <input
                        type="checkbox"
                        checked={active.includes(i)}
                        aria-label={title(i) + translate('参与')}
                        onChange={(e) => {
                          exclude(e.target.checked ? excluded.filter((n) => n !== i) : [...excluded, i])
                          adjust(undefined)
                        }}
                      />
                    )}
                    <b>{title(i)}</b>
                    {bills[i]?.name}
                  </label>
                  {field && (
                    <label>
                      {translate(field)}
                      <input
                        inputMode={method === 'percent' || method === 'amounts' ? 'decimal' : 'numeric'}
                        aria-label={title(i) + translate(field)}
                        disabled={!active.includes(i)}
                        value={value(i)}
                        onChange={(e) => {
                          setValues({ ...values, [i]: e.target.value })
                          adjust(undefined)
                        }}
                      />
                      {method === 'percent' ? '%' : method === 'amounts' ? 'USD' : ''}
                    </label>
                  )}
                  <strong>
                    {pieces.length ? money(pieces.reduce((sum, p) => sum + p.total, 0)) : '—'}
                  </strong>
                </div>
                {extra > 0 && (
                  <b className="warning">
                    {translate('尾差')} +{extra}¢
                  </b>
                )}
                {pieces.length > 0 && (
                  <small>
                    {translate('折前')} {money(pieces.reduce((sum, p) => sum + p.subtotal, 0))} ·{' '}
                    {translate('优惠')} {money(pieces.reduce((sum, p) => sum + p.discount, 0))} ·{' '}
                    {translate('税额')} {money(pieces.reduce((sum, p) => sum + p.tax, 0))}
                  </small>
                )}
              </div>
            )
          })}
        </section>
      </div>
      {base && base.extras.length > 0 && (
        <div className="billing-tools">
          {extras.length > 3 && (
            <button disabled={start === 0} onClick={() => page(start - 3)}>
              {translate('上一页')}
            </button>
          )}
          {extras.slice(start, start + 3).map((bill, k) => (
            <label key={k}>
              {translate('尾差归属')} {extras.length > 1 && start + k + 1}
              <select
                aria-label={translate('尾差归属') + (k ? ' ' + (k + 1) : '')}
                value={bill}
                onChange={(e) =>
                  adjust(extras.map((v, j) => (j === start + k ? Number(e.target.value) : v)))
                }
              >
                {active
                  .filter((i) => method !== 'remainder' || i !== 0)
                  .map((i) => (
                    <option value={i} key={i}>
                      {title(i)}
                    </option>
                  ))}
              </select>
            </label>
          ))}
          {extras.length > 3 && (
            <button disabled={start + 3 >= extras.length} onClick={() => page(start + 3)}>
              {translate('下一页')}
            </button>
          )}
          {manual && <button onClick={() => adjust(undefined)}>{translate('恢复自动尾差')}</button>}
        </div>
      )}
      {(stale || !preview) && (
        <p role="alert">
          {translate(
            stale
              ? '订单已更新，请关闭后重新核对。'
              : partial
                ? '请选齐同一分摊的所有菜品'
                : !indices.length
                  ? '付款人数须为 1 至 1000'
                  : method === 'percent'
                    ? '比例合计须为 100%'
                    : method === 'amounts'
                      ? '金额合计须等于分摊金额'
                      : '请核对人数、金额和尾差归属',
          )}
        </p>
      )}
      <footer className="billing-tools">
        <strong>
          {translate('分摊金额')} {money(amount)}
          {byPerson &&
            preview &&
            ' · ' + translate('参与人数') + ' ' + targets.reduce((n, t) => n + (t.value ?? 0), 0)}
        </strong>
        <button onClick={cancel}>{translate('取消')}</button>
        <button className="primary" disabled={!preview || locked} onClick={save}>
          {translate('应用分摊')}
        </button>
      </footer>
    </div>
  )
}
