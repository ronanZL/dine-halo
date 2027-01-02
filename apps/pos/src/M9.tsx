import { stamp, primaryName, dishName } from './preferences.ts'
import type { Product } from '@dinehalo/pricing'
import { local } from './payments.ts'
import { t as translate } from './translate.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, TriangleAlert } from 'lucide-react'
import type { Store } from './api.ts'
import { money } from './ui.tsx'
import { M10 } from './M10.tsx'

type Availability = {
  enabled: boolean
  paused: boolean
  syncIssue: string | null
}

type Alert = { ok: boolean; pendingOrders: number; update: boolean }
const alertKey = ['web-alerts']
export function useWebAlerts(api: Store) {
  const station = api.station
  const permitted = !!station && (station.manager || station.session.role === 'cashier') && !api.blind
  const alerts = useQuery({
    queryKey: [...alertKey, station?.session.employeeId],
    enabled: permitted && !api.offline,
    queryFn: async ({ signal }) => {
      const response = await station!.access('/api/m9', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'alerts' }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
      })
      if (!response.ok) throw Error('HOST')
      return (await response.json()) as Alert
    },
    refetchInterval: 5000,
    retry: false,
    networkMode: 'always',
  })
  return permitted && alerts.data?.ok ? alerts.data : undefined
}

type MenuItem = Pick<Product, 'code' | 'zh' | 'en' | 'base'>
type Connection = Availability & {
  products?: MenuItem[]
  changes?: { code: string; kind: string; fields: string[]; station?: string }[]
  mode?: string
  lastHeartbeat: string | null
  pendingOrders: number
  latest: number | null
  reason: string | null
  auto: boolean
  lastSync: string | null
  ok: boolean
  issue: string | null
  bound: string | null
  store: string | null
  through: number
  version: number
  pending: number
  error?: string
}

function MenuChanges({
  current,
  products,
  version,
  changes = [],
}: {
  changes?: Connection['changes']
  current: MenuItem[]
  products: MenuItem[]
  version: number
}) {
  const before = new Map(current.map((p) => [p.code, p]))
  const after = new Map(products.map((p) => [p.code, p]))
  const removed = current.filter((p) => !after.has(p.code))
  const labels = {
    removed: local('移除', 'Removed'),
    added: local('新增', 'Added'),
    repriced: local('调价', 'Repriced'),
    renamed: local('改名', 'Renamed'),
    configured: local('配置调整', 'Settings changed'),
    kept: local('保留', 'Kept'),
  }
  const groups: Record<keyof typeof labels, MenuItem[]> = {
    removed,
    added: [],
    repriced: [],
    renamed: [],
    configured: [],
    kept: [],
  }
  const details = new Map(changes.map((c) => [c.code, c]))
  for (const item of products) {
    const old = before.get(item.code)
    if (!old) groups.added.push(item)
    else if (old.base !== item.base) groups.repriced.push(item)
    else if (old.zh !== item.zh || old.en !== item.en) groups.renamed.push(item)
    else if (details.get(item.code)?.kind === 'edit') groups.configured.push(item)
    else groups.kept.push(item)
  }
  return (
    <div className="menu-comparison">
      <div className="menu-impact">
        <span>{local(`当前 ${current.length} 道菜`, `Current menu · ${current.length} items`)}</span>
        <ArrowRight size={19} aria-hidden="true" />
        <strong>
          {local(
            `应用 V${version} 后 ${products.length} 道菜`,
            `After V${version} · ${products.length} items`,
          )}
        </strong>
      </div>
      {removed.length > 0 && (
        <div className="menu-removal">
          <TriangleAlert size={18} aria-hidden="true" />
          {local(
            `${removed.length} 道菜将从点餐菜单移除，已点菜品保留原价。`,
            `${removed.length} ${removed.length === 1 ? 'item' : 'items'} will be removed. Existing orders keep their prices.`,
          )}
        </div>
      )}
      <table aria-label={local('菜单变更明细', 'Menu changes')}>
        <thead>
          <tr>
            <th scope="col">{local('变更', 'Change')}</th>
            <th scope="col">{local('菜品', 'Item')}</th>
            <th scope="col">{local('当前基础价', 'Current base price')}</th>
            <th scope="col">{local(`应用 V${version} 后`, `After V${version}`)}</th>
          </tr>
        </thead>
        <tbody>
          {(Object.keys(groups) as (keyof typeof labels)[]).map((kind) =>
            groups[kind].map((item) => {
              const old = before.get(item.code)
              const next = after.get(item.code)
              const detail = details.get(item.code)
              const settings =
                detail?.kind === 'edit'
                  ? detail.fields.filter((k) => !['base', 'en', 'zh', 'station'].includes(k))
                  : []
              const renamed = old && (old.zh !== item.zh || old.en !== item.en)
              // A change to the secondary language can be hidden by a single-language preference.
              const hiddenRename = renamed && dishName(old) === dishName(item)
              const displayName = (p: MenuItem) => (hiddenRename ? p.zh + ' / ' + p.en : dishName(p))
              return (
                <tr key={item.code} data-change={kind}>
                  <td>
                    <span>
                      {detail?.kind === 'archive'
                        ? local('下架', 'Delisted')
                        : detail?.kind === 'restore'
                          ? local('恢复', 'Restored')
                          : labels[kind]}
                    </span>
                  </td>
                  <th scope="row">
                    <span className="menu-code">{item.code}</span>
                    {displayName(item)}
                    {next && detail?.station && detail.fields.includes('station') && (
                      <small>
                        {local('档口', 'Station')} · {detail.station}
                      </small>
                    )}
                    {settings.length > 0 && (
                      <small>
                        {settings.some((k) =>
                          ['fried', 'modifiers', 'soups', 'hidden', 'template'].includes(k),
                        )
                          ? local('套餐或选项已调整', 'Options changed')
                          : local('其他菜品设置已调整', 'Item settings changed')}
                      </small>
                    )}
                    {renamed && (
                      <small>
                        {local('原名', 'Previously')} · {displayName(old)}
                      </small>
                    )}
                  </th>
                  <td>{old ? money(old.base) : '—'}</td>
                  <td>{next ? money(next.base) : local('不再提供', 'Not offered')}</td>
                </tr>
              )
            }),
          )}
        </tbody>
      </table>
      <small>
        {local(
          '按菜品编号对比名称和基础价，不含临时价和选项加价。',
          'Names and base prices by item code. Overrides and extras are excluded.',
        )}
      </small>
    </div>
  )
}

function cloudMessage(code: string, simulation: boolean) {
  switch (code) {
    case 'INVENTORY_REQUIRED':
      return local('等待门店库存同步。', 'Waiting for store inventory to sync.')
    case 'DAY_CLOSED':
      return local('请先开启营业日。', 'Open the business day first.')
    case 'MENU_REQUIRED':
      return local('请先确认应用云端菜单。', 'Review and apply a cloud menu first.')
    case 'COMMAND_MISMATCH':
      return local('操作编号冲突，请核对接单设置。', 'Request conflict. Verify the web order setting.')
    case 'UNBOUND':
      return simulation
        ? local(
            '未配置云端连接。请先在本工作树运行 . .\\tooling\\m9-pg.ps1 并启动 Cloud Core，再重启 pnpm dev:store。已有配置时只需重启门店服务。',
            'Cloud not configured. Run . .\\tooling\\m9-pg.ps1 and start Cloud Core, then restart pnpm dev:store. If already configured, just restart Store Core.',
          )
        : local(
            '未配置云端连接，请联系管理员配置门店主机。',
            'Ask an administrator to configure the store host.',
          )
    case 'CLOUD_CONFIG':
      return local(
        '云端配置无效，请检查门店标识、地址和主机配置后重启门店服务。',
        'Check the store ID, address and host configuration, then restart Store Core.',
      )
    case 'BOUND':
      return local(
        '已绑定其他门店，已停止同步。请核对门店标识。',
        'Store IDs do not match. Sync stopped.',
      )
    case 'GENERATION':
    case 'FORBIDDEN':
      return local(
        '未获授权，请核对经理权限、门店标识和主机凭据。',
        'Check manager access, store ID and host credentials.',
      )
    case 'OFFLINE':
      return local(
        '无法连接云端。请检查 Cloud Core 是否运行，再重试同步。本地仍可营业。',
        'Cloud unavailable. Check Cloud Core and retry. Local sales can continue.',
      )
    case 'LOCAL_CHANGED':
      return local(
        '门店菜单已变动，请在工作室重新读取并核对后发布。',
        'Local menu changed. Refresh and review in Menu Studio.',
      )
    case 'LOCAL_DRAFT':
      return local(
        '有未处理的本地菜单草稿，请先在菜单管理中处理后再同步。',
        'Resolve the local menu draft before syncing.',
      )
    case 'KITCHEN_ROUTE':
      return local('菜单档口不匹配，请核对厨房配置。', 'Check kitchen routing before syncing.')
    case 'DAMAGED':
    case 'INVALID_MENU':
      return local(
        '云端菜单校验失败，请核对发布版本。',
        'Cloud menu validation failed. Check the release.',
      )
    case 'WATERMARK':
    case 'CONFLICT':
      return local(
        '同步记录不一致，请联系管理员核对门店和同步进度。',
        'Sync conflict. Ask an administrator to check the store and progress.',
      )
    case 'STALE_MENU':
      return local(
        '发布版本已变化，请重新查看菜单更新。',
        'Release changed. Review the latest version again.',
      )
    case 'INVALID':
      return local(
        '请检查 Cloud Core 和 Store Core 是否已更新并重启。',
        'Check that Cloud Core and Store Core are up to date and restarted.',
      )
    case 'HOST':
      return local('无法读取门店状态，请检查 Store Core 并刷新。', 'Check Store Core and refresh.')
    default:
      return local('同步未完成', 'Sync incomplete') + ' · ' + code
  }
}

type Toggle = { enabled: boolean; commandId: string }
function availability(info: Availability) {
  return info.paused ? local('暂停接单', 'Orders paused') : local('开放接单', 'Accepting orders')
}

export function CloudConnection({ api }: { api: Store }) {
  const [info, show] = useState<Connection>()
  const [error, fail] = useState('')
  const [message, notify] = useState('')
  const [busy, working] = useState(false)
  const [review, preview] = useState<number>()
  const bind = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const lock = useRef(false)
  const { access, session } = api.station!
  const client = useQueryClient()
  const key = 'web-toggle:' + session.deviceId + ':' + session.employeeId
  const [pending, remember] = useState<Toggle | null>(() =>
    JSON.parse(sessionStorage.getItem(key) ?? 'null'),
  )
  const load = useCallback(
    async (
      action: 'status' | 'snapshot' | 'connect' | 'previewMenu' | 'applyMenu' | 'toggle' | 'retry',
      version?: number,
      toggle?: Toggle,
    ) => {
      if (lock.current) return
      lock.current = true
      working(true)
      fail('')
      notify('')
      preview(undefined)
      const request = async (op: string) => {
        const response = await access('/api/m9', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: op,
            ...(op === 'applyMenu' || op === 'previewMenu'
              ? { version }
              : op === 'toggle'
                ? toggle
                : {}),
          }),
          signal: AbortSignal.timeout(12000),
        })
        if (response.status >= 500) throw Error('HOST')
        return (await response.json()) as Connection
      }
      try {
        if (toggle) {
          sessionStorage.setItem(key, JSON.stringify(toggle))
          remember(toggle)
        }
        const result = await request(action)
        if (toggle && typeof result.ok === 'boolean') {
          sessionStorage.removeItem(key)
          remember(null)
        }
        if (!result.ok) {
          fail(result.error ?? 'HOST')
          if (action !== 'status' && action !== 'snapshot') {
            const fresh = await request('status')
            if (fresh.ok) show(fresh)
          }
          return
        }
        show(result)
        if (action === 'previewMenu') {
          preview(version)
          return
        }
        if (action !== 'status' && action !== 'snapshot')
          void client.invalidateQueries({ queryKey: alertKey })
        if (action === 'connect')
          notify(
            result.pending
              ? local('本批上传完成，仍有待上传事件', 'Batch uploaded. More events pending.')
              : local('营业数据同步成功', 'Sales synced'),
          )
        if (action === 'applyMenu') notify(local('菜单已更新', 'Menu updated'))
      } catch {
        fail('HOST')
        show(undefined)
      } finally {
        working(false)
        lock.current = false
      }
    },
    [access, client, key],
  )
  useEffect(() => {
    void load('status')
  }, [load])
  useEffect(() => {
    if (review !== undefined) {
      panel.current?.focus({ preventScroll: true })
      panel.current?.scrollIntoView({ block: 'start' })
      return
    }
    const timer = setInterval(() => {
      if (!document.hidden) void load('snapshot')
    }, 30000)
    return () => clearInterval(timer)
  }, [load, review])
  const online = !!info && !info.issue && info.latest != null
  const issue = error || info?.issue || info?.syncIssue
  const update = online && info.latest! > info.version
  const unavailable = busy || !online || api.offline
  const state = api.state!
  return (
    <div className="ops-panel cloud-connection">
      <div className="cloud-heading">
        <strong className={online ? 'online' : 'warning'}>
          {online
            ? local('云端在线', 'Cloud online')
            : busy
              ? local('正在检测', 'Checking')
              : info?.issue === 'UNBOUND'
                ? local('未配置', 'Not configured')
                : info?.issue === 'OFFLINE'
                  ? local('云端离线', 'Cloud offline')
                  : local('连接异常', 'Connection issue')}
        </strong>
        <button disabled={busy} onClick={() => void load('status')}>
          {local('刷新状态', 'Refresh status')}
        </button>
        {issue && info?.bound && (
          <button disabled={busy || api.offline} onClick={() => void load('retry')}>
            {local('重试同步', 'Retry sync')}
          </button>
        )}
      </div>
      {issue && (
        <p role="alert" className="warning">
          {cloudMessage(issue, !!state.m7?.simulation)}
        </p>
      )}
      {message && (
        <p role="status" className="online">
          {message}
        </p>
      )}
      <dl>
        <dt>{local('门店名称', 'Store')}</dt>
        <dd>{primaryName(state.store)}</dd>
        <dt>{local('门店标识', 'Store ID')}</dt>
        <dd>{info?.store ?? '—'}</dd>
        <dt>{local('绑定状态', 'Binding')}</dt>
        <dd>
          {info?.bound ? local('已绑定', 'Bound') : info?.store ? local('待绑定', 'Ready to bind') : '—'}
        </dd>
        <dt>{local('最近营业数据同步', 'Last sales sync')}</dt>
        <dd>
          {info?.lastSync ? stamp(info.lastSync, state.store.zone) : local('暂无记录', 'No record')}
        </dd>
      </dl>
      <section>
        <h3>{local('网页接单', 'Web orders')}</h3>
        <dl>
          <dt>{local('接单开关', 'Order setting')}</dt>
          <dd>{!info ? '—' : info.enabled ? local('已开启', 'Enabled') : local('已暂停', 'Paused')}</dd>
          <dt>{local('实际接单状态', 'Availability')}</dt>
          <dd data-testid="web-availability">{info ? availability(info) : '—'}</dd>
          <dt>{local('最近心跳', 'Last heartbeat')}</dt>
          <dd>
            {info?.lastHeartbeat
              ? stamp(info.lastHeartbeat, state.store.zone)
              : local('暂无记录', 'No record')}
          </dd>
          <dt>{local('待确认订单', 'Pending orders')}</dt>
          <dd>{info?.pendingOrders ?? '—'}</dd>
        </dl>
        {pending && (
          <p className="warning">
            {local('操作结果待核对，请用原编号重试。', 'Result unknown. Retry the original request.')}
          </p>
        )}
        <button
          className="cloud-action"
          disabled={busy || api.offline || (!pending && !info?.bound)}
          onClick={() =>
            void load(
              'toggle',
              undefined,
              pending ?? { enabled: !info?.enabled, commandId: crypto.randomUUID() },
            )
          }
        >
          {pending
            ? local('核对原操作', 'Retry original request')
            : info?.enabled
              ? local('暂停网页接单', 'Pause web orders')
              : local('开启网页接单', 'Enable web orders')}
        </button>
        {info?.bound && (!online || info.syncIssue === 'OFFLINE') && (
          <p className="warning">
            {local(
              '云端离线，接单状态以云端最后收到的心跳为准。',
              'Cloud offline. Availability depends on the last heartbeat received.',
            )}
          </p>
        )}
      </section>
      <section>
        <h3>{local('营业数据同步', 'Sales sync')}</h3>
        <dl>
          <dt>{local('同步状态', 'Status')}</dt>
          <dd>
            {!info?.bound
              ? local('尚未绑定', 'Not bound')
              : !info.pending
                ? local('无待上传数据', 'No pending events')
                : online
                  ? local('等待上传', 'Pending upload')
                  : local('等待恢复连接', 'Waiting for connection')}
          </dd>
          <dt>{local('待上传事件', 'Pending events')}</dt>
          <dd>{info?.pending ?? '—'}</dd>
          <dt>{local('自动同步', 'Automatic sync')}</dt>
          <dd>{info?.auto ? local('已开启', 'Enabled') : local('未开启', 'Disabled')}</dd>
        </dl>
        <button
          ref={bind}
          className="cloud-action"
          disabled={unavailable}
          onClick={() => void load('connect')}
        >
          {info?.bound
            ? local('同步营业数据', 'Sync sales')
            : local('绑定并同步营业数据', 'Bind and sync sales')}
        </button>
      </section>
      <section>
        <h3>{local('菜单更新', 'Menu updates')}</h3>
        <dl>
          <dt>{local('当前门店版本', 'Applied release')}</dt>
          <dd>{!info ? '—' : info.version ? 'V' + info.version : local('本地菜单', 'Local menu')}</dd>
          <dt>{local('云端最新版本', 'Latest cloud release')}</dt>
          <dd>{!online ? '—' : info.latest ? 'V' + info.latest : local('尚未发布', 'Not published')}</dd>
          <dt>{local('菜单状态', 'Menu status')}</dt>
          <dd>
            {!online
              ? '—'
              : update
                ? local('有新版本可用', 'Update available')
                : info.version === info.latest && info.version
                  ? local('已是最新版本', 'Up to date')
                  : local('使用本地菜单', 'Using local menu')}
          </dd>
        </dl>
        {review !== undefined ? (
          <div className="cloud-review" ref={panel} tabIndex={-1}>
            <div className="menu-release">
              <b>{local('发布原因', 'Release reason')}</b>
              <span>{info?.reason || '—'}</span>
            </div>
            {!info?.bound && (
              <div className="menu-binding">
                <span id="menu-bind-hint">
                  {local(
                    '应用菜单前，请先绑定门店并同步营业数据。',
                    'Bind the store and sync sales before applying this menu.',
                  )}
                </span>
                <button
                  className="cloud-action"
                  disabled={unavailable}
                  onClick={() => {
                    bind.current?.focus()
                    bind.current?.scrollIntoView({ block: 'center' })
                  }}
                >
                  {local('前往绑定', 'Go to binding')}
                </button>
              </div>
            )}
            {info?.products && (
              <MenuChanges
                version={review}
                changes={info.changes}
                current={state.catalog.history.at(-1)?.products.filter((p) => !p.archived) ?? state.menu}
                products={info.products}
              />
            )}
            <div className="menu-decision">
              <span>
                {info?.mode === 'merge'
                  ? local(
                      '增量更新 · 确认后按上表启用新版本。新菜缺少路由时按已有档口补齐，保留现有厨房规则。',
                      'Incremental update. Existing routes stay in place. New items can use a matching station.',
                    )
                  : local(
                      '确认后将替换本店整份菜单。请先核对本地草稿。',
                      'This replaces the entire store menu. Check local drafts first.',
                    )}
              </span>
              <button disabled={busy} onClick={() => preview(undefined)}>
                {translate('取消')}
              </button>
              <button
                className="cloud-action"
                disabled={unavailable || !info?.bound || !update || review !== info.latest}
                aria-describedby={!info?.bound ? 'menu-bind-hint' : undefined}
                onClick={() => void load('applyMenu', review)}
              >
                {local('确认应用', 'Apply')} V{review}
              </button>
            </div>
          </div>
        ) : (
          <button
            className="cloud-action"
            disabled={unavailable || !update}
            onClick={() => void load('previewMenu', info?.latest ?? undefined)}
          >
            {local('查看菜单更新', 'Review menu update')}
          </button>
        )}
      </section>
      <details>
        <summary>{local('技术详情', 'Technical details')}</summary>
        <p>
          {local('已同步至', 'Synced through')} #{info?.through ?? '—'} · {state.store.zone}
        </p>
        {info?.bound && (
          <p>
            {local('已绑定', 'Bound')} · {info.bound}
          </p>
        )}
        {issue && <p>{issue}</p>}
      </details>
      <small>
        {local(
          '页面每 30 秒刷新。门店核心服务在后台同步，网页来单需在「订单 → 网页订单」人工确认。',
          'Refreshes every 30 seconds. Store Core syncs in the background. Confirm orders in Orders → Web orders.',
        )}
      </small>
    </div>
  )
}

type Inbox = {
  id: string
  status: string
  due: string
  total: number
  delivery: boolean
  payment: string
  lines: { code: string; choices: string[] }[]
}
type Feed = Availability & {
  ok: boolean
  items: Inbox[]
  version: number
  through: number
  error?: string
  store: string
}
export function M9({ api }: { api: Store }) {
  const [feed, setFeed] = useState<Feed>()
  const [busy, setBusy] = useState(false)
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const lock = useRef(false)
  const { access, manager } = api.station!
  const client = useQueryClient()
  const refresh = api.refresh
  const call = useCallback(
    async (action = 'orders', id?: string, reason?: string) => {
      if (lock.current) return
      lock.current = true
      setBusy(true)
      try {
        const response = await access('/api/m9', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, id, reason }),
          signal: AbortSignal.timeout(12000),
        })
        const data: Feed = await response.json()
        if (!data.ok) throw Error(data.error ?? 'OFFLINE')
        setFeed(data)
        if (action !== 'orders') {
          setError('')
          void client.invalidateQueries({ queryKey: alertKey })
          if (action === 'accept') void refresh()
        }
      } catch (e) {
        setError(e instanceof Error && /^[A-Z_]+$/.test(e.message) ? e.message : 'HOST')
      } finally {
        lock.current = false
        setBusy(false)
      }
    },
    [access, client, refresh],
  )
  useEffect(() => {
    void call()
    const timer = setInterval(() => {
      if (!document.hidden) void call()
    }, 5000)
    return () => clearInterval(timer)
  }, [call])
  return (
    <section aria-label={translate('网页接单 · Online orders')}>
      <h2>{translate('网页接单 · Online orders')}</h2>
      <div className="collection">
        <button disabled={busy} onClick={() => void call('sync')}>
          {local('刷新网页订单', 'Refresh web orders')}
        </button>
        {error && <p role="alert">{cloudMessage(error, !!api.state?.m7?.simulation)}</p>}
        {feed && (
          <>
            {!error && feed.syncIssue && (
              <p className="warning">{cloudMessage(feed.syncIssue, !!api.state?.m7?.simulation)}</p>
            )}
            <p>
              {feed.store} {local('· 菜单 V', '· Menu V')}
              {feed.version} · {availability(feed)}
            </p>
            <h3>
              {local('待确认订单', 'Pending orders')} · {feed.items.length}
            </h3>
            {!manager && feed.items.length > 0 && (
              <p>{local('请经理或店主确认来单。', 'Ask a manager or owner to confirm orders.')}</p>
            )}
            {!feed.items.length && <p>{translate('暂无待接网页订单')}</p>}
            {feed.items.map((o) => (
              <section key={o.id}>
                <h3>
                  {o.delivery ? translate('配送') : translate('自取')} · {money(o.total)} ·{' '}
                  {stamp(o.due, api.state!.store.zone)}
                </h3>
                <p>
                  {o.id} ·{' '}
                  {o.status === 'pending' ? local('待确认', 'Pending') : local('待核实', 'Verify order')}{' '}
                  ·{' '}
                  {o.payment === 'arrival'
                    ? translate('到店付款')
                    : translate('模拟预付 · ') + o.payment}
                </p>
                <p>{o.lines.map((l) => [l.code, ...l.choices].join(' / ')).join(' · ')}</p>
                {manager && (
                  <>
                    {['arrival', 'hold'].includes(o.payment) && (
                      <label>
                        {translate('拒单原因')}{' '}
                        <input
                          value={reasons[o.id] ?? ''}
                          onChange={(e) => setReasons({ ...reasons, [o.id]: e.target.value })}
                          maxLength={120}
                        />
                      </label>
                    )}
                    {['arrival', 'hold'].includes(o.payment) && (
                      <button disabled={busy || !!error} onClick={() => void call('accept', o.id)}>
                        {o.status === 'pending' ? translate('确认接单') : translate('核实后重试建单')}
                      </button>
                    )}
                    {['arrival', 'hold'].includes(o.payment) && (
                      <button
                        disabled={busy || !reasons[o.id]?.trim()}
                        onClick={() => void call('reject', o.id, reasons[o.id])}
                      >
                        {translate('拒单')}{' '}
                      </button>
                    )}
                    {o.status === 'authorized' && o.payment === 'hold' && (
                      <button disabled={busy} onClick={() => void call('captureFault', o.id)}>
                        {translate('模拟已扣未建')}{' '}
                      </button>
                    )}
                    {o.payment === 'chargedUnknown' && (
                      <button disabled={busy} onClick={() => void call('refundFault', o.id)}>
                        {translate('模拟退款超时')}{' '}
                      </button>
                    )}
                    {o.payment === 'refundPending' && (
                      <button disabled={busy} onClick={() => void call('refundConfirmed', o.id)}>
                        {translate('模拟查原款已退')}{' '}
                      </button>
                    )}
                  </>
                )}
              </section>
            ))}
          </>
        )}
      </div>
      <h3>{local('网页订单履约', 'Web order fulfillment')}</h3>
      <M10 web api={api} close={() => void api.refresh()} />
    </section>
  )
}
