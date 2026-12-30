import { stamp } from './preferences.ts'
import { useStation } from './identity/Station.tsx'
import { t as translate } from './translate.ts'
import { useState, useRef } from 'react'
import { demoManager, type Command, type OrderView } from '@dinehalo/contracts'
import {
  distribute,
  compile,
  demoMenu,
  price,
  menuIssues,
  type MenuIssue,
  type Menu,
  type Product,
  type Offer,
} from '@dinehalo/pricing'
import type { Store } from './api.ts'
import { money, Modal } from './ui.tsx'
import { Choices } from './PortionEditor.tsx'
import { Modifiers } from './Modifiers.tsx'
import './menu.css'
function productLabel(p: Product, index: number) {
  return [
    translate('第') + ' ' + (index + 1) + ' ' + translate('款') + ' ·',
    p.code,
    p.zh.trim() || p.en.trim() || translate('未命名商品'),
  ]
    .filter(Boolean)
    .join(' ')
}
type Props = { api: Store; close: () => void }
export function Consent({
  reason,
  approve,
  approved,
  change,
}: {
  reason: string
  approved: boolean
  approve: (v: boolean) => void
  change: (v: string) => void
}) {
  const station = useStation()
  return (
    <div className="consent">
      <input
        aria-label={translate('操作原因')}
        placeholder={translate('操作原因（必填）')}
        maxLength={160}
        value={reason}
        onChange={(e) => {
          change(e.target.value)
          approve(false)
        }}
      />
      {!station && (
        <label>
          <input
            type="checkbox"
            checked={approved}
            disabled={!reason.trim()}
            onChange={(e) => approve(e.target.checked)}
          />{' '}
          {translate('演示经理批准')}
        </label>
      )}
    </div>
  )
}
export function useConsent() {
  const station = useStation()
  const [reason, change] = useState('')
  const [approved, approve] = useState(false)
  return {
    form: <Consent {...{ reason, change, approved, approve }} />,
    reset: () => approve(false),
    ok: (!!station || approved) && !!reason.trim(),
    auth: { reason, ...(approved && !station ? { approvedBy: demoManager as typeof demoManager } : {}) },
  }
}
export function Discount({ api, close, order }: { order: OrderView } & Props) {
  const [version] = useState(order.version)
  const [portionId, setId] = useState('')
  const bills = api.state?.splits?.find((p) => p.orderIds.includes(order.id))?.bills ?? []
  const bill = bills.find((b) => 'bill-' + b.id === portionId)
  const [mode, setMode] = useState<'fixed' | 'percent' | 'remove'>('fixed')
  const [value, setValue] = useState(0)
  const consent = useConsent()
  const selected = order.portions
    .filter(
      (p) =>
        p.status === 'sent' &&
        !p.paid &&
        (bill
          ? bill.portionIds.includes(p.id) ||
            bill.pieces?.some((x) => x.portionId === p.id && x.total === p.total)
          : !portionId || p.id === portionId),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  let totals
  try {
    const lines = distribute(
      selected,
      mode === 'remove' ? undefined : { mode, value },
      !portionId || !!bill,
    )
    totals =
      lines.reduce((sum, line) => sum + line.total, 0) -
      selected.reduce((sum, line) => sum + line.total, 0) +
      (order.check?.due ?? 0)
  } catch {
    totals = null
  }
  return (
    <Modal title={translate('核对优惠')} api={api} close={close}>
      <div
        className="management"
        onChangeCapture={(e) => {
          if (!(e.target as HTMLElement).closest('.consent')) consent.reset()
        }}
      >
        <label>
          {translate('优惠范围')}
          <select value={portionId} onChange={(e) => setId(e.target.value)}>
            <option value="" disabled={!!order.splitPaid}>
              {translate('整单 · 全部送出后可用')}
            </option>
            {bills.map((b) => (
              <option key={b.id} value={'bill-' + b.id}>
                {translate('账单')} {b.number} {b.name}
              </option>
            ))}
            {order.portions.map(
              (p, i) =>
                p.status === 'sent' && (
                  <option key={p.id} value={p.id} disabled={!!p.paid}>
                    {i + 1} · {p.zh} {money(p.subtotal)}
                  </option>
                ),
            )}
          </select>
        </label>
        <label>
          {translate('方式')}
          <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="fixed">{translate('固定金额（美分）')}</option>
            <option value="percent">{translate('比例（1000 基点 = 10%）')}</option>
            <option value="remove">{translate('撤销优惠')}</option>
          </select>
        </label>
        {mode !== 'remove' && (
          <label>
            {translate('优惠值')}
            <input type="number" min={1} value={value} onChange={(e) => setValue(+e.target.value)} />
          </label>
        )}
        <p>{translate('单品与整单优惠互斥。修改菜品前请先撤销整单优惠。')}</p>
        {order.portions
          .filter(
            (p) => p.paid || bill?.pieces?.some((x) => x.portionId === p.id && x.total !== p.total),
          )
          .map((p) => (
            <p key={p.id}>
              {p.zh} · {translate(p.paid ? '已有实收，不参与优惠' : '共享分摊，不参与优惠')}
            </p>
          ))}
        <p>
          {translate('参与金额')} {money(selected.reduce((n, p) => n + p.subtotal, 0))}
        </p>
        <p className="review">
          {translate('应收')} {money(order.check?.due ?? 0)} →{' '}
          {translate(totals === null ? '请核对优惠范围和数值' : money(totals))}
        </p>
        {version !== order.version && (
          <p role="alert">{translate('订单已更新，请关闭后重新核对优惠。')}</p>
        )}
        {consent.form}
        <button
          className="primary"
          disabled={
            totals === null ||
            !selected.length ||
            (!!order.splitPaid && !portionId) ||
            version !== order.version ||
            !consent.ok ||
            api.busy ||
            api.offline ||
            !!api.uncertain
          }
          onClick={async () => {
            if (
              await api.submit(
                {
                  kind: 'discount',
                  orderId: order.id,
                  version,
                  dayId: order.dayId,
                  mode,
                  value,
                  ...(bill ? { billId: bill.id } : portionId ? { portionId } : {}),
                  ...consent.auth,
                },
                false,
                { amount: totals ?? 0 },
              )
            )
              close()
          }}
        >
          {translate('确认优惠')}
        </button>
      </div>
    </Modal>
  )
}
function Preview({ offer }: { offer: Offer }) {
  const [selected, select] = useState<Record<string, string>>(() =>
    Object.fromEntries(offer.groups.map((g) => [g.id, g.defaultId ?? ''])),
  )
  let result
  try {
    result = price(offer, Object.values(selected), offer.tax ?? 0)
  } catch {
    result = null
  }
  return (
    <div className="review">
      <b>
        {offer.code} · {offer.zh} · {translate(offer.source)} {money(offer.base)}
      </b>{' '}
      {translate(offer.blocked)}
      <Choices offer={offer} selected={selected} select={select} />
      {result ? (
        <>
          <p>
            {translate('顾客单 ·')} {result.en} {result.choices.map((o) => o.en).join(' / ')}
          </p>
          <p>
            {translate('厨票 ·')} {offer.station} · {offer.zh}{' '}
            {result.choices
              .map((o) => (o.group === 'soup' ? translate('汤档 ') : '') + o.zh)
              .join(' / ')}
          </p>
          <strong>
            {translate('加价')} {money(result.extra)} {translate('· 税')} {money(result.tax)}{' '}
            {translate('· 合计')} {money(result.total)}
          </strong>
        </>
      ) : (
        <p>{translate('请完成有效选配')}</p>
      )}
    </div>
  )
}
function RemoveNew({ label, remove }: { label: string; remove: () => void }) {
  const [confirming, setConfirming] = useState(false)
  return confirming ? (
    <div className="remove-new">
      <p>
        {translate('从草稿移除「')}
        {label}
        {translate('」？其他商品的修改会保留。')}
      </p>
      <button className="secondary" onClick={() => setConfirming(false)}>
        {translate('取消移除')}
      </button>
      <button className="danger" onClick={remove}>
        {translate('确认移除')}
      </button>
    </div>
  ) : (
    <button className="remove-link" onClick={() => setConfirming(true)}>
      {translate('移除新品')}
    </button>
  )
}
type Adjust = Extract<Command, { kind: 'adjust' }>
export function Management({ api, close, code }: Props & { code?: string }) {
  const state = api.state!
  const cat = state.catalog
  const settings = state.settings?.[0]
  const profile = settings?.version ? settings.data : undefined
  const [initial] = useState(cat)
  const [draft, setDraft] = useState<Menu>(() => initial.history.at(-1) ?? demoMenu())
  const [filter, setFilter] = useState('')
  const [index, setIndex] = useState(0)
  const [tab, show] = useState(code ? '停售与调价' : '编辑菜单')
  const [web, setWeb] = useState(false)
  const [at, setAt] = useState(() => new Date().toISOString())
  const [poolId, setPool] = useState(state.stock.find((s) => s.code === code)?.poolId ?? 'general-tso')
  const [mode, setMode] = useState<Adjust['mode']>('add')
  const [amount, setAmount] = useState(0)
  const [minutes, setMinutes] = useState(30)
  const [target, setTarget] = useState(code ?? state.menu[0]?.code ?? 'C12')
  const [channel, setChannel] = useState<'store' | 'web' | 'all'>('store')
  const [action, setAction] = useState('暂停')
  const consent = useConsent()
  const p = draft.products[index]!
  function update(fields: Partial<Product>) {
    setDraft({
      ...draft,
      products: draft.products.map((v, i) => (i === index ? { ...v, ...fields } : v)),
    })
  }
  const editor = useRef<HTMLDivElement>(null)
  const [protectedIds] = useState(
    () => new Set([demoMenu(), ...initial.history].flatMap((m) => m.products.map((item) => item.id))),
  )
  const removable = draft.products.length > 1 && !protectedIds.has(p.id)
  const errors = menuIssues(draft)
  const grouped = Map.groupBy(errors, (e) => e.index)
  function locate(issue: MenuIssue) {
    consent.reset()
    setFilter('')
    if (issue.index !== null) setIndex(issue.index)
    show('编辑菜单')
    requestAnimationFrame(() => {
      const field = editor.current?.querySelector<HTMLElement>('[data-field="' + issue.field + '"]')
      if (!field) return
      const details = field.closest('details')
      if (details) details.open = true
      field.focus({ preventScroll: true })
      field.scrollIntoView({ block: 'center' })
    })
  }
  function fieldProps(field: string) {
    const issue = errors.find((e) => e.field === field && (e.index === null || e.index === index))
    return { 'data-field': field, 'aria-invalid': !!issue, title: issue?.message }
  }
  function removeNew() {
    if (!removable) return
    const products = draft.products.filter((_, i) => i !== index)
    setDraft({ ...draft, products })
    setIndex(Math.min(index, products.length - 1))
    setFilter('')
    consent.reset()
  }

  const preview = errors.length
    ? null
    : compile(
        profile ? { ...draft, zone: state.store.zone } : draft,
        at,
        web ? 'web' : 'store',
        cat.overrides,
        cat.revision + 1,
        Object.fromEntries(
          cat.pools.filter((p) => p.mode !== 'unlimited').map((p) => [p.id, p.remaining]),
        ),
        profile,
      )[index]
  const pool = initial.pools.find((v) => v.id === poolId) ?? initial.pools[0]!
  const old = initial.history.at(-1)
  const stale = initial.revision !== cat.revision || initial.draft?.version !== cat.draft?.version
  const locked = api.busy || api.offline || !!api.uncertain || !consent.ok
  const reasons = [
    api.offline && '主机失联，请重新连接',
    api.uncertain && '请先核对未决操作',
    api.busy && '正在提交，请稍候',
    stale && '版本已变化，请重新载入',
    errors.length > 0 && '请先修正 ' + errors.length + ' 项问题',
    !consent.auth.reason.trim() ? '请填写操作原因' : !consent.ok && '请勾选演示经理批准',
  ]
    .filter(Boolean)
    .join('。')
  const products = old?.products ?? []
  const removed = (old?.products ?? []).filter((v) => !draft.products.some((t) => t.id === v.id))
  const changed = draft.products.filter(
    (v) =>
      JSON.stringify(v) !== JSON.stringify(old?.products.find((t) => t.id === v.id)) ||
      (v.template === 'lunch' && v.fried === undefined && old?.fried !== draft.fried),
  )
  const targets = [
    ...new Set(
      state.menu.flatMap((o) => [
        o.code,
        ...(o.family || !o.pool ? [] : ['pool:' + o.pool]),
        ...o.groups.flatMap((g) =>
          g.options
            .filter((v) => !v.id.endsWith('-none'))
            .flatMap((v) => [
              'option:' + v.id,
              o.code + ':' + v.id,
              ...(v.pool ? ['pool:' + v.pool] : []),
            ]),
        ),
      ]),
    ),
  ]
  const affected = state.menu.filter(
    (o) =>
      target === o.code ||
      target === 'pool:' + o.pool ||
      o.groups.some((g) =>
        g.options.some((v) =>
          ['option:' + v.id, o.code + ':' + v.id, 'pool:' + v.pool].includes(target),
        ),
      ),
  )
  const priceChange = action.includes('调价')
  async function save() {
    if (locked || stale || (tab === '试算与激活' && errors.length)) return
    const shared = { revision: initial.revision, ...consent.auth }
    const receipt =
      tab === '试算与激活'
        ? await api.submit({
            ...shared,
            kind: 'activate',
            menu: draft,
            draftVersion: initial.draft?.version ?? 0,
          })
        : tab === '调量'
          ? await api.submit({
              kind: 'adjust',
              mode,
              amount,
              pool: pool.id,
              version: pool.version,
              ...consent.auth,
            })
          : await api.submit({
              ...shared,
              kind: 'override',
              target,
              channel,
              amount: priceChange ? amount : null,
              minutes,
              remove: action === '恢复' || action === '取消调价',
            })
    if (receipt) close()
  }
  return (
    <Modal title={translate('菜单管理 · 当前版本 ' + cat.revision)} api={api} close={close}>
      <div
        ref={editor}
        className="management"
        onChangeCapture={(e) => {
          if (!(e.target as HTMLElement).closest('.consent')) consent.reset()
        }}
      >
        <div className="tabs">
          {['编辑菜单', '试算与激活', '停售与调价', '调量'].map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                show(t)
                consent.reset()
              }}
            >
              {translate(t)}
            </button>
          ))}
        </div>
        {tab === '编辑菜单' && initial.draft && (
          <button
            className="secondary"
            onClick={() => {
              setDraft(initial.draft!.menu)
              setIndex(0)
              setFilter('')
            }}
          >
            {translate('载入已存草稿 · 基于版本')} {initial.draft.revision} {translate('· 请复核变化')}
          </button>
        )}
        {stale && (
          <p role="alert">
            {translate('其他终端已更新，请核对差异并关闭重新载入。当前商品')}{' '}
            {state.menu.map((o) => o.code + ' ' + money(o.base)).join('、')}
          </p>
        )}
        {(tab === '编辑菜单' || tab === '试算与激活') && (
          <div className="row">
            <input
              aria-label={translate('筛选商品')}
              placeholder={translate('分类、名称或别名')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <label>
              {translate('商品')}
              <select
                aria-label={translate('商品')}
                value={index}
                onChange={(e) => setIndex(+e.target.value)}
              >
                {draft.products.map((v, i) => (
                  <option
                    key={i}
                    value={i}
                    hidden={
                      ![v.zh, v.en, v.code, v.alias, ...v.categories]
                        .join(' ')
                        .toLowerCase()
                        .includes(filter.toLowerCase())
                    }
                  >
                    {productLabel(v, i)} {v.zh && v.en ? ' · ' + v.en : ''}
                    {translate(grouped.has(i) ? ' · 需修正' : '')}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {tab === '编辑菜单' ? (
          <>
            <div className="row">
              <small>
                {translate(old ? '从营业版本编辑' : 'M3 虚构样单 · 尚未激活')}{' '}
                {translate('· 金额单位为美分')}
              </small>
              <button
                className="secondary"
                onClick={() => {
                  setDraft({
                    ...draft,
                    products: [...draft.products, { ...p, id: crypto.randomUUID(), code: '' }],
                  })
                  setFilter('')
                  setIndex(draft.products.length)
                }}
              >
                {translate('复制为新品')}
              </button>
              <button
                className="secondary"
                onClick={() => {
                  setDraft({
                    ...draft,
                    products: [
                      ...draft.products,
                      {
                        id: crypto.randomUUID(),
                        code: '',
                        zh: '',
                        en: '',
                        pool: '',
                        spec: '标准份',
                        base: 0,
                        tax: 0,
                        categories: ['常用'],
                        template: 'single',
                        lunchOnly: false,
                      },
                    ],
                  })
                  setFilter('')
                  setIndex(draft.products.length)
                }}
              >
                {translate('新建商品')}
              </button>
            </div>
            {removable && <RemoveNew key={p.id} label={productLabel(p, index)} remove={removeNew} />}
            {grouped.has(index) && (
              <div className="issue-links">
                <strong>{productLabel(p, index)}</strong>
                {grouped.get(index)!.map((issue, i) => (
                  <button key={i} onClick={() => locate(issue)}>
                    {translate(issue.message)}
                  </button>
                ))}
              </div>
            )}
            <div className="row">
              <small>
                {translate('同池关联')}{' '}
                {draft.products
                  .filter(
                    (v) =>
                      v.pool === p.pool ||
                      (v.template === 'pair' && ['beef', 'general-tso'].includes(p.pool)),
                  )
                  .map((v) => v.code)
                  .join('、')}{' '}
                {translate('· 复制默认共用原池，可另填新池')}
              </small>
              {[-1, 1].map((n) => (
                <button
                  key={n}
                  disabled={!draft.products[index + n]}
                  onClick={() => {
                    const copy = draft.products.slice()
                    copy.splice(index, 1)
                    copy.splice(index + n, 0, p)
                    setDraft({ ...draft, products: copy })
                    setIndex(index + n)
                  }}
                >
                  {translate(n < 0 ? '上移' : '下移')}
                </button>
              ))}
            </div>
            <div className="fields">
              {(
                [
                  ['code', '菜号'],
                  ['zh', '中文名'],
                  ['en', '英文名'],
                  ['spec', '规格'],
                  ['pool', '出品池'],
                ] as const
              ).map(([k, label]) => (
                <label key={k}>
                  {translate(label)}
                  <input
                    {...fieldProps(k)}
                    value={p[k]}
                    maxLength={64}
                    onChange={(e) => update({ [k]: e.target.value })}
                  />
                </label>
              ))}
              <label>
                {translate('分类（逗号分隔）')}
                <input
                  {...fieldProps('categories')}
                  value={p.categories.join(',')}
                  onChange={(e) => update({ categories: e.target.value.split(/[,，]/) })}
                />
              </label>
              <label>
                {translate('别名')}
                <input value={p.alias ?? ''} onChange={(e) => update({ alias: e.target.value })} />
              </label>
              <label>
                {translate('逻辑档口')}
                <input
                  value={p.station ?? '热档'}
                  onChange={(e) => update({ station: e.target.value })}
                />
              </label>
              <label>
                {translate('模板')}
                <select
                  {...fieldProps('template')}
                  value={p.template}
                  onChange={(e) => update({ template: e.target.value as Product['template'], units: 1 })}
                >
                  <option value="single">{translate('单点')}</option>
                  <option value="lunch">{translate('午餐 · 汤饭')}</option>
                  <option value="pair">{translate('双人 · 两道主菜')}</option>
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={p.lunchOnly}
                  onChange={(e) => update({ lunchOnly: e.target.checked })}
                />{' '}
                {translate('仅午市')}
              </label>
              {p.template !== 'pair' && (
                <label>
                  {translate('每份扣减量')}
                  <input
                    type="number"
                    min={1}
                    max={20}
                    {...fieldProps('units')}
                    value={p.units ?? 1}
                    onChange={(e) => update({ units: +e.target.value })}
                  />
                </label>
              )}
              {(
                [
                  ['archived', '归档'],
                  ['storeOff', '堂食下架'],
                  ['webOff', '网页下架'],
                ] as const
              ).map(([k, l]) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={!!p[k]}
                    onChange={(e) => update({ [k]: e.target.checked })}
                  />
                  {translate(l)}
                </label>
              ))}
              {p.template === 'pair' && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!p.distinct}
                    onChange={(e) => update({ distinct: e.target.checked })}
                  />{' '}
                  {translate('主菜不可重复')}
                </label>
              )}
              {(
                [
                  ['base', '基础价'],
                  ['tax', '税率（基点）'], // 可由门店税率覆盖
                  ['lunch', '午市价'],
                  ['web', '网页价'],
                  ['cross', '网页午市价'],
                  ['fried', '换饭例外 · 空白跟随'],
                ] as const
              ).map(([k, label]) => (
                <label key={k}>
                  {translate(label)}
                  <input
                    type="number"
                    min={0}
                    {...fieldProps(k)}
                    value={p[k] ?? ''}
                    onChange={(e) => {
                      const next = { ...p }
                      if (e.target.value === '' && k !== 'base' && k !== 'tax') delete next[k]
                      else next[k] = +e.target.value
                      updateDraft(next)
                    }}
                  />
                </label>
              ))}
            </div>
            {profile && (
              <p>
                {translate('门店设置生效中。本商品实际税率')}{' '}
                {((preview?.tax ?? p.tax) / 100).toFixed(3)}
                {translate('%，菜单基点仅用于跟随菜单的商品。')}
              </p>
            )}
            {p.template === 'lunch' && (
              <div className="row">
                {translate('网页隐藏汤品')}{' '}
                {['egg', 'hot', 'wonton'].map((id, i) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      {...fieldProps('hidden')}
                      checked={!!p.hidden?.includes(id)}
                      onChange={(e) =>
                        update({
                          hidden: e.target.checked
                            ? [...(p.hidden ?? []), id]
                            : (p.hidden ?? []).filter((v) => v !== id),
                        })
                      }
                    />
                    {translate(['蛋花汤', '酸辣汤', '云吞汤'][i])}
                  </label>
                ))}
              </div>
            )}
            {(p.template !== 'pair' || !!p.modifiers?.length) && (
              <Modifiers groups={p.modifiers ?? []} change={(modifiers) => update({ modifiers })} />
            )}
            <details>
              <summary>{translate('换饭模板与版本回退')}</summary>
              {!profile && (
                <>
                  <p>
                    {translate('营业时段与时区请在设置中修改。首次保存门店设置前可在此编辑午市窗口。')}
                  </p>
                  {([['lunchHours', '午市窗口']] as const).map(([k, label]) => (
                    <label key={k}>
                      {translate(label)}
                      <input
                        {...fieldProps('store-' + k)}
                        value={draft[k]}
                        onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                      />
                    </label>
                  ))}
                </>
              )}
              <label>
                {translate('共享炒饭加价')}
                <input
                  type="number"
                  {...fieldProps('store-fried')}
                  value={draft.fried}
                  onChange={(e) => setDraft({ ...draft, fried: +e.target.value })}
                />
              </label>
              {initial.history.map((v, i) => (
                <button
                  className="secondary"
                  key={i}
                  onClick={() => {
                    setIndex(0)
                    setDraft(v)
                  }}
                >
                  {translate('载入第')} {i + 1} {translate('版为草稿')}
                </button>
              ))}
            </details>
            <button
              className="secondary"
              onClick={() => {
                setIndex(0)
                setDraft(demoMenu())
              }}
            >
              {translate('重新载入 M3 样单')}
            </button>
          </>
        ) : tab === '试算与激活' ? (
          <>
            <p>
              {translate('堂食与网页 · 变化')} {changed.length + removed.length} {translate('款')}{' '}
              {changed.map((v) => v.code || translate('未命名商品')).join('、')}{' '}
              {removed.length > 0 && (
                <strong className="warning">
                  {translate('移除')} {removed.map((v) => v.code).join('、')}
                </strong>
              )}{' '}
              {translate('· 换饭例外')}{' '}
              {translate(
                draft.products
                  .filter((v) => v.fried !== undefined)
                  .map((v) => v.code)
                  .join('、') || '无',
              )}
            </p>
            <details>
              <summary>{translate('版本差异 · 核对后再激活')}</summary>
              {removed.map((v) => (
                <p key={v.id}>
                  {translate('移除')} · {v.code} · {v.zh} · {v.en}
                </p>
              ))}
              {changed.map((v, i) => {
                const prev = old?.products.find((t) => t.id === v.id)
                return (
                  <p key={i}>
                    {prev && prev.code !== v.code && prev.code + ' → '}
                    {productLabel(v, draft.products.indexOf(v))} ·{' '}
                    {translate(prev ? money(prev.base) : '新增')} → {money(v.base)}{' '}
                    {translate(v.template === 'lunch' ? '炒饭 ' + money(v.fried ?? draft.fried) : '')}{' '}
                    {translate('· 税率')} {v.tax} {translate('基点 ·')}{' '}
                    {translate(v.archived ? '归档' : v.categories.join('、'))}
                  </p>
                )
              })}
            </details>
            {preview && (
              <>
                <label>
                  {translate('试算时间（UTC）')}
                  <input
                    type="datetime-local"
                    value={at.slice(0, 16)}
                    onChange={(e) => {
                      if (e.target.value) setAt(new Date(e.target.value + 'Z').toISOString())
                    }}
                  />
                </label>
                <label>
                  <input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} />{' '}
                  {translate('网页预览 · 不下单')}
                </label>
                <Preview key={index + at + web} offer={preview} />
              </>
            )}
            {errors.length > 0 && (
              <section className="menu-issues" aria-label={translate('菜单校验')}>
                <h3>
                  {translate('有')} {translate(errors.length)} {translate('项需要修正')}
                </h3>
                <small>{translate('点击下方问题，跳转到对应字段。')}</small>
                {[...grouped].map(([row, issues]) => (
                  <div className="issue-links" key={row ?? 'store'}>
                    <strong>
                      {row === null ? translate('门店设置') : productLabel(draft.products[row]!, row)}
                    </strong>
                    {issues.map((issue, i) => (
                      <button key={i} onClick={() => locate(issue)}>
                        {translate(issue.message)}
                      </button>
                    ))}
                  </div>
                ))}
              </section>
            )}
          </>
        ) : tab === '调量' ? (
          <>
            <label>
              {translate('库存池')}
              <select value={pool.id} onChange={(e) => setPool(e.target.value)}>
                {initial.pools.map((v) => (
                  <option key={v.id}>{v.id}</option>
                ))}
              </select>
            </label>
            <p>
              {translate('关联')}{' '}
              {state.menu
                .filter(
                  (o) =>
                    o.pool === pool.id ||
                    o.groups.some((g) => g.options.some((v) => v.pool === pool.id)) ||
                    state.stock.some((s) => s.code === o.code && s.poolId === pool.id),
                )
                .map((o) => o.code)
                .join('、')}{' '}
              {translate('· 当前')} {translate(pool.mode === 'unlimited' ? '不限量' : pool.remaining)} →{' '}
              {translate(
                mode === 'add' ? pool.remaining + amount : mode === 'unlimited' ? '不限量' : amount,
              )}
            </p>
            <label>
              {translate('方式')}
              <select value={mode} onChange={(e) => setMode(e.target.value as Adjust['mode'])}>
                {Object.entries({
                  add: '补量',
                  set: '校准（0 为售罄）',
                  temporary: '临时 · 次日不限量',
                  daily: '每日重置',
                  total: '总量延续',
                  unlimited: '不限量',
                }).map(([k, v]) => (
                  <option key={k} value={k}>
                    {translate(v)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {translate('份数')}
              <input type="number" value={amount} onChange={(e) => setAmount(+e.target.value)} />
            </label>
          </>
        ) : (
          <>
            {!products.length && <p>{translate('请先激活 M3 菜单')}</p>}
            <label>
              {translate('调整')}
              <select
                value={action}
                onChange={(e) => {
                  setAction(e.target.value)
                  if (e.target.value.includes('调价')) {
                    setChannel('store')
                    if (target.startsWith('pool:') || target.startsWith('option:'))
                      setTarget(state.menu[0]!.code)
                  }
                }}
              >
                {['暂停', '恢复', '临时调价', '取消调价'].map((v) => (
                  <option key={v} value={v}>
                    {translate(v)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {translate('目标')}
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                {targets
                  .filter((t) => !priceChange || (!t.startsWith('pool:') && !t.startsWith('option:')))
                  .map((t) => (
                    <option value={t} key={t}>
                      {t} ·{' '}
                      {translate(
                        state.menu.find((o) => o.code === t)?.zh ??
                          state.menu
                            .flatMap((o) => o.groups.flatMap((g) => g.options))
                            .find((o) => t.endsWith(':' + o.id))?.zh ??
                          '共享出品',
                      )}
                    </option>
                  ))}
              </select>
            </label>
            <p>
              {translate('影响')}{' '}
              {affected.map((o) => o.code + ' ' + o.zh + ' ' + money(o.base)).join('、')}{' '}
              {translate('·\n              停售不会清零')}
            </p>
            <label>
              {translate('渠道')}
              <select
                disabled={priceChange}
                value={channel}
                onChange={(e) => setChannel(e.target.value as typeof channel)}
              >
                <option value="store">{translate('堂食')}</option>
                <option value="web">{translate('网页')}</option>
                <option value="all">{translate('全部')}</option>
              </select>
            </label>
            <label>
              {translate('分钟（停售填 0 手动恢复）')}
              <input type="number" value={minutes} onChange={(e) => setMinutes(+e.target.value)} />
            </label>
            {priceChange && (
              <label>
                {translate('临时价（美分，仅堂食商品或其选项）')}
                <input type="number" value={amount} onChange={(e) => setAmount(+e.target.value)} />
              </label>
            )}
            {cat.overrides.map((o, i) => (
              <small key={i}>
                {o.target} · {o.channel} · {translate(o.amount === null ? '停售' : money(o.amount))} ·{' '}
                {translate(o.until ? stamp(o.until, state.store.zone) : '手动恢复')} · {o.reason}
              </small>
            ))}
          </>
        )}
        {tab !== '编辑菜单' && (
          <>
            {consent.form}
            {tab === '试算与激活' && reasons && (
              <p className="activation-reason" id="activation-reason" role="status">
                {translate('暂不能激活 ·')} {translate(reasons)}
              </p>
            )}
            <div className="menu-actions">
              {tab === '试算与激活' && (
                <button
                  className="secondary"
                  disabled={locked || stale}
                  onClick={async () => {
                    if (
                      await api.submit({
                        kind: 'saveMenu',
                        revision: initial.revision,
                        draftVersion: initial.draft?.version ?? 0,
                        menu: draft,
                        ...consent.auth,
                      })
                    )
                      close()
                  }}
                >
                  {translate('保存草稿 · 不激活')}
                </button>
              )}
              <button
                className="primary"
                aria-describedby={tab === '试算与激活' && reasons ? 'activation-reason' : undefined}
                disabled={
                  locked ||
                  stale ||
                  (tab === '试算与激活' && !!errors.length) ||
                  (tab === '停售与调价' && !old)
                }
                onClick={() => void save()}
              >
                {translate(tab === '试算与激活' ? '激活此版本' : '确认调整')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
  function updateDraft(next: Product) {
    setDraft({ ...draft, products: draft.products.map((v, i) => (i === index ? next : v)) })
  }
}
