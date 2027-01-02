import { useState } from 'react'
import { Search } from 'lucide-react'
import type { KitchenProgressItem, KitchenProgressOrder, State } from '@dinehalo/contracts'
import { t as translate } from '../translate.ts'
import { dishName, stamp } from '../preferences.ts'
import './progress.css'

const states = {
  pending: '待制作',
  started: '制作中',
  completed: '已完成',
  unknown: '待核实纸票',
  stopped: '已停做',
} as const
const filters = [
  ['open', '未交付'],
  ['cooking', '未完成'],
  ['done', '已完成'],
  ['handed', '已交付'],
  ['notice', '改退'],
] as const

function label(order: KitchenProgressOrder) {
  return (
    order.tableId ??
    (order.mode === 'toGo' ? (order.source === 'phone' ? '自取' : '外带') : '店内') +
      ' #' +
      String(order.pickup ?? 0).padStart(3, '0')
  )
}
function source(order: KitchenProgressOrder) {
  if (order.tableId) return '堂食'
  if (order.mode === 'eatIn') return '店内用餐'
  return order.source === 'phone' ? '电话' : '柜台'
}
function active(order: KitchenProgressOrder) {
  return order.items.filter((item) => item.active)
}
function notices(order: KitchenProgressOrder) {
  return order.items.some((item) => item.notice) || order.tickets.length > 0
}
function cooked(order: KitchenProgressOrder) {
  const items = active(order)
  return (
    !!items.length && items.every((item) => item.progress === 'completed' || item.progress === 'stopped')
  )
}
function overall(order: KitchenProgressOrder) {
  if (notices(order) && order.items.some((item) => item.notice)) return '改退'
  const items = active(order)
  if (items.some((item) => item.progress === 'unknown')) return '待核实纸票'
  if (cooked(order)) return '已完成'
  if (items.some((item) => item.progress === 'started')) return '制作中'
  return '待制作'
}
function matches(order: KitchenProgressOrder, term: string) {
  if (!term) return true
  const pickup = String(order.pickup ?? '')
  return (
    order.tableId?.toLowerCase().includes(term) ||
    pickup === term ||
    pickup.padStart(3, '0') === term ||
    order.items.some((item) => dishName(item).toLowerCase().includes(term) || item.zh.includes(term))
  )
}

export function KitchenProgress({ state }: { state: State }) {
  const [query, search] = useState('')
  const [filter, setFilter] = useState<(typeof filters)[number][0]>('open')
  const board = state.kitchenProgress
  if (!board)
    return (
      <section className="workspace">
        <h1>{translate('厨房')}</h1>
        <p className="warning mt-5">
          {translate('门店核心服务不支持制作进度。请升级并重启服务，刷新收银终端。')}
        </p>
      </section>
    )
  const term = query.trim().toLowerCase().replace(/^#/, '')
  const shown = board
    .filter((order) => {
      if (filter === 'open' && order.collected) return false
      if (filter === 'cooking' && (order.collected || cooked(order))) return false
      if (filter === 'done' && (order.collected || !cooked(order))) return false
      if (filter === 'handed' && !order.collected) return false
      if (filter === 'notice' && !notices(order)) return false
      return matches(order, term)
    })
    .sort((a, b) => a.when.localeCompare(b.when) || (a.pickup ?? 0) - (b.pickup ?? 0))
  return (
    <section className="workspace h-full kitchen-progress">
      <div className="row">
        <div className="flex items-center gap-4">
          <h1>{translate('厨房')}</h1>
          <span className="badge">
            {shown.length} {translate('单')}
          </span>
        </div>
        <small className="muted">{translate('按单查看制作进度 · 未交付优先')}</small>
      </div>
      <div className="kitchen-progress-filters">
        <label>
          <Search size={18} />
          <input
            type="search"
            aria-label={translate('查找订单')}
            placeholder={translate('桌号、取餐号或菜名')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <select
          aria-label={translate('制作状态')}
          value={filter}
          onChange={(e) => setFilter(e.target.value as (typeof filters)[number][0])}
        >
          {filters.map(([value, name]) => (
            <option key={value} value={value}>
              {translate(name)}
            </option>
          ))}
        </select>
      </div>
      {!shown.length && (
        <p className="muted">{translate(board.length ? '没有匹配的订单' : '暂无厨房任务')}</p>
      )}
      <div className="kitchen-progress-grid">
        {shown.map((order) => (
          <article
            key={order.orderId}
            className={'kitchen-progress-card' + (cooked(order) ? ' done' : '')}
          >
            <div className="row">
              <h2>{translate(label(order))}</h2>
              <span className={cooked(order) ? 'badge' : 'badge neutral'}>
                {translate(overall(order))}
              </span>
            </div>
            <p className="font-semibold">{translate(source(order))}</p>
            <p className="muted">
              {translate(
                (order.due ? '预计 ' : '送厨 ') +
                  stamp(order.due ?? order.queued ?? order.when, order.zone),
              )}{' '}
              {order.zone}
            </p>
            <div className="kitchen-progress-flags">
              <span>{translate(order.paid ? '已付款' : '未付款')}</span>
              {order.mode === 'toGo' && <span>{translate(order.ready ? '已备好' : '未备好')}</span>}
              <span>{translate(order.collected ? '已交付' : '未交付')}</span>
            </div>
            <div className="kitchen-progress-lines">
              {order.items.map((item) => (
                <Line key={item.id} item={item} />
              ))}
              {order.tickets.map((ticket) => (
                <p
                  key={ticket.kind + ticket.created + ticket.portionNo}
                  className="kitchen-progress-ticket"
                >
                  {translate(ticket.kind === 'void' ? '撤销票' : '改菜票')} · {translate('第')}{' '}
                  {ticket.batchNo} {translate('批')} · {translate('份序')} {ticket.portionNo} ·{' '}
                  {dishName(ticket)}
                  {(ticket.choices ?? []).length > 0 && ' · ' + ticket.choices.join(' / ')}
                </p>
              ))}
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

function Line({ item }: { item: KitchenProgressItem }) {
  return (
    <p>
      <b>{dishName(item)}</b>
      {item.choices.length > 0 && ' · ' + item.choices.join(' / ')}
      {item.note && ' · ' + item.note}
      <small>
        {item.station && translate('档口') + ' ' + item.station + ' · '}
        {translate('份序')} {item.portionNo} · {translate('第')} {item.batchNo} {translate('批')} ·{' '}
        <span className="kitchen-progress-status">
          {translate(item.notice ? '改退待处理' : states[item.progress])}
        </span>
      </small>
    </p>
  )
}
