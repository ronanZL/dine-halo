import { t as translate } from './translate.ts'
import { primaryName, secondaryName } from './preferences.ts'
import { Management } from './Menu.tsx'
import { useDraft } from './identity/Station.tsx'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import type { State } from '@dinehalo/contracts'
import { price, type Offer } from '@dinehalo/pricing'
import { money, Modal } from './ui.tsx'
import type { Store } from './api.ts'
import { Choices } from './PortionEditor.tsx'
export function Options({
  offer,
  api,
  close,
  add,
  tax,
  guard = false,
}: {
  guard?: boolean
  offer: Offer
  api: Store
  close: () => void
  add: (o: Offer, choices: string[], note: string) => Promise<void>
  tax: number
}) {
  const [selected, select] = useDraft('choices', () =>
    Object.fromEntries(offer.groups.map((g) => [g.id, g.defaultId ?? ''])),
  )
  const [discard, setDiscard] = useState(false)
  const ids = Object.values(selected)
  const [note, setNote] = useDraft('note', '')
  let quote
  try {
    quote = price(offer, ids, tax)
  } catch {
    quote = null
  }
  const ready = !!quote
  return (
    <Modal
      title={offer.code + ' · ' + primaryName(offer)}
      api={api}
      close={() => {
        if (
          guard &&
          !api.uncertain &&
          (note || offer.groups.some((g) => selected[g.id] !== (g.defaultId ?? '')))
        )
          setDiscard(!discard)
        else close()
      }}
    >
      {discard ? (
        <>
          <p className="py-5">{translate('放弃未保存的选配？')}</p>
          <div className="row">
            <button className="secondary" onClick={() => setDiscard(false)}>
              {translate('继续选配')}
            </button>
            <button className="danger" onClick={close}>
              {translate('放弃选配')}
            </button>
          </div>
        </>
      ) : (
        <>
          <small>{secondaryName(offer)}</small>
          {offer.family && (
            <p>
              {translate(offer.distinct ? '请选择不同主菜' : '可重复选择')}{' '}
              {translate('· 每道分别确认做法')}
            </p>
          )}
          {!!offer.retained?.length && (
            <p className="warning">
              {translate('保留第')} {offer.retained.join('、')}{' '}
              {translate('道，不重做、不重复扣量。新增制作')} {2 - offer.retained.length}{' '}
              {translate('道。')}
            </p>
          )}
          <Choices offer={offer} selected={selected} select={select} />
          {offer.basis && (
            <input
              className="finder mb-3"
              placeholder={translate('备注 · 不改变价格')}
              value={note}
              maxLength={160}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
          <button
            disabled={!ready || !quote || api.busy || api.offline || !!api.uncertain}
            className="primary w-full"
            onClick={() => void add(offer, ids, note)}
          >
            {translate(
              quote
                ? '加入订单 · ' + money(quote.total)
                : offer.family
                  ? '请核对两道主菜和做法'
                  : offer.modifiers?.length
                    ? '请检查各组选择数量'
                    : '请选择汤品',
            )}
          </button>
        </>
      )}
    </Modal>
  )
}

export function DishGrid({
  blocked,
  state,
  api,
  hasBill,
  pick,
}: {
  state: State
  api: Store
  hasBill: boolean
  pick: (offer: Offer) => void
  blocked?: boolean
}) {
  const [manage, setManage] = useState('')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const modern = !!state.catalog.history.length
  const stock = new Map(state.stock.map((s) => [s.code, s]))
  const poolSizes = Map.groupBy(state.stock, (s) => s.poolId)
  function availability(code: string) {
    const item = stock.get(code)
    if (item && state.catalog.pools.some((p) => p.id === item.poolId && p.mode === 'unlimited'))
      return '不限量'
    if (!item) return '未配置'
    if (!item.remaining) return '售罄'
    const shared = (poolSizes.get(item.poolId)?.length ?? 0) > 1
    return (shared ? '共享余 ' : '余 ') + item.remaining + ' 份'
  }

  return (
    <>
      {' '}
      <div className="area row">
        {modern ? (
          <>
            <input
              className="finder"
              placeholder={translate('菜号 / 中文 / English')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="finder"
              aria-label={translate('菜单分类')}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">{translate('全部分类')}</option>
              {[...new Set(state.menu.flatMap((o) => o.categories ?? []))].map((v) => (
                <option value={v} key={v}>
                  {v}
                </option>
              ))}
            </select>
          </>
        ) : (
          <span>{translate('全部菜品')}</span>
        )}
        <small>
          {translate(hasBill ? '可继续加菜' : '套餐需先选配')} {translate('· 送厨时扣减余量')}
        </small>
      </div>
      <div className="menu">
        {state.menu
          .filter(
            (o) =>
              (!category || o.categories?.includes(category)) &&
              [o.code, o.zh, o.en, o.alias]
                .join(' ')
                .toLowerCase()
                .includes(search.trim().toLowerCase()),
          )
          .map((o) => (
            <div className="dish-wrap" key={o.code}>
              <button
                className="dish"
                disabled={
                  blocked ||
                  !!o.blocked ||
                  (!modern &&
                    !stock.get(o.code)?.remaining &&
                    !state.catalog.pools.some(
                      (p) => p.id === stock.get(o.code)?.poolId && p.mode === 'unlimited',
                    ))
                }
                onClick={() => {
                  api.clear()
                  pick(o)
                }}
              >
                <span className="row w-full">
                  <b>{o.code}</b>
                  <Plus size={18} />
                </span>
                <h3>
                  {primaryName(o)}
                  {o.spec && o.spec !== '标准份' ? ' · ' + o.spec : ''}
                </h3>
                <small>{secondaryName(o)}</small>
                <span className="row w-full mt-auto pt-2">
                  <span className="text-lg">{money(o.base)}</span>
                  <small title={translate(o.source)}>
                    {translate(o.blocked || (o.family ? '任选两道' : availability(o.code)))}
                  </small>
                </span>
              </button>
              {modern && (
                <button
                  className="quick"
                  aria-label={translate('管理商品') + ' ' + primaryName(o)}
                  onClick={() => setManage(o.code)}
                >
                  {translate('更多')}
                </button>
              )}
            </div>
          ))}
      </div>
      {manage && <Management api={api} code={manage} close={() => setManage('')} />}
    </>
  )
}
