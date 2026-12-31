import { useContext, useLayoutEffect, useRef, type RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { SettingsAccess } from './identity/SettingsAccess.ts'
import { M8 } from './M8.tsx'
import { CloudConnection } from './M9.tsx'
import { M12 } from './M12.tsx'
import { ReaderSettings } from './Payments.tsx'
import {
  Wallet,
  CreditCard,
  Monitor,
  Users,
  Printer,
  ChefHat,
  Cloud,
  Wrench,
  ChartNoAxesCombined,
  ClipboardList,
} from 'lucide-react'
import { t as translate } from './translate.ts'
import { ServiceSettings } from './Service.tsx'
import { SplitSettings } from './Split.tsx'
import { ChangeSettings } from './Collections.tsx'
import { useEffect, useState } from 'react'
import { Building2, CalendarClock, Languages, Percent, History, ArrowRight } from 'lucide-react'
import { useStation } from './identity/Station.tsx'
import { useQuery } from '@tanstack/react-query'
import type { SettingsHistory, Settings, SettingsVersion } from '@dinehalo/contracts'
import { effectiveTax, settingsIssue, taxCents } from '@dinehalo/pricing'
import type { Store } from './api.ts'
import { Modal, money, Feedback } from './ui.tsx'
import { useConsent } from './Menu.tsx'
import { usePreferences, changePref, stamp, dishName } from './preferences.ts'
import './settings.css'
import { LanguageMenu } from './LanguageMenu.tsx'
import type { ReactNode } from 'react'
function SettingsFrame({
  api,
  close,
  children,
  title,
}: {
  api: Store
  close: () => void
  children: ReactNode
  title: string
}) {
  if (!api.station)
    return (
      <Modal api={api} close={close} title={title}>
        {children}
      </Modal>
    )
  return (
    <section className="settings-center">
      <div className="row center-top">
        <h2>{translate('设置中心')}</h2>
        <LanguageMenu />
        <button className="secondary" onClick={api.station.lock}>
          {translate('锁屏')}
        </button>
        <button className="primary" disabled={api.busy} onClick={close}>
          {translate('返回收银')}
        </button>
      </div>
      <Feedback api={api} />
      {children}
    </section>
  )
}

const tabs = [
  ['门店资料', Building2],
  ['营业设置', CalendarClock],
  ['终端偏好', Languages],
  ['税率设置', Percent],
  ['版本历史', History],
] as const
const fields = {
  approvalMode: '改退菜审批模式',
  zh: '中文店名',
  en: '英文店名',
  address: '街道地址',
  city: '城市',
  region: '州 / 省',
  postal: '邮编',
  phone: '门店电话',
  logo: '门店 Logo',
  zone: '门店时区',
  cutoff: '营业日切点',
  hours: '堂食营业',
  webHours: '网页营业',
  lunchHours: '午市窗口',
  special: '特殊日期',
  defaultRate: '默认税率',
  groups: '税率分组',
  rules: '商品税率',
}
type Form = { data: Settings; update: (v: Partial<Settings>) => void }
const zones = [
  ...new Set([
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'UTC',
    ...Intl.supportedValuesOf('timeZone'),
  ]),
]
function LocalTime({ zone }: { zone: string }) {
  const [now, tick] = useState(() => new Date().toISOString())
  useEffect(() => {
    const id = setInterval(() => tick(new Date().toISOString()), 10000)
    return () => clearInterval(id)
  }, [])
  try {
    return <strong>{stamp(now, zone)}</strong>
  } catch {
    return <span className="warning">{translate('无效时区')}</span>
  }
}
function Profile({ data, update }: Form) {
  const [error, warn] = useState('')
  async function upload(file?: File) {
    if (!file) return
    try {
      if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 100000) throw Error()
      const image = await createImageBitmap(file)
      image.close()
      const reader = new FileReader()
      reader.onload = () => {
        update({ logo: String(reader.result) })
        warn('')
      }
      reader.readAsDataURL(file)
    } catch {
      warn('请使用不超过 100 KB 的 PNG 或 JPEG 图片')
    }
  }
  return (
    <>
      <div className="row setting-note">
        <div>
          <b>{translate('美国 · USD')}</b>
          <p>{translate('本店使用美元结算')}</p>
        </div>
        {data.logo && <img className="brand" alt="Logo" src={data.logo} />}
        <label>
          {translate('门店 Logo')}
          <input
            type="file"
            accept="image/png,image/jpeg"
            onChange={(e) => void upload(e.target.files?.[0])}
          />
        </label>
        {data.logo && (
          <button className="secondary" onClick={() => update({ logo: '' })}>
            {translate('移除')}
          </button>
        )}
      </div>
      {error && <p className="warning">{translate(error)}</p>}
      <div className="setting-fields">
        {(['zh', 'en', 'address', 'city', 'region', 'postal', 'phone'] as const).map((k) => (
          <label key={k}>
            {translate(fields[k])}
            <input
              maxLength={k === 'zh' || k === 'en' ? 48 : 160}
              value={data[k]}
              onChange={(e) => update({ [k]: e.target.value })}
            />
          </label>
        ))}
      </div>
    </>
  )
}
function Hours({ data, update }: Form) {
  return (
    <>
      <div className="setting-fields">
        <label>
          {translate('门店时区')}
          <input
            list="zones"
            maxLength={160}
            value={data.zone}
            onChange={(e) => update({ zone: e.target.value })}
            onFocus={(e) => e.target.select()}
          />
          <datalist id="zones">
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </label>
        <label>
          {translate('营业日切点')}
          <select value={data.cutoff} onChange={(e) => update({ cutoff: +e.target.value })}>
            {Array.from({ length: 24 }, (_, i) => (
              <option value={i} key={i}>
                {String(i).padStart(2, '0')}:00
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="row setting-note">
        <LocalTime zone={data.zone} />
        <span>{translate('营业中调整时区和切点，下次开日生效')}</span>
      </div>
      <p>
        {translate('0 为周日，6 为周六，* 为每天。用英文逗号分段，例如 1 09:00-14:00,1 17:00-02:00')}
      </p>
      {(['hours', 'webHours', 'lunchHours'] as const).map((k) => (
        <label key={k}>
          {translate(fields[k])}
          <input value={data[k]} maxLength={1024} onChange={(e) => update({ [k]: e.target.value })} />
        </label>
      ))}
      <div className="row">
        <h2>{translate('特殊日期')}</h2>
        <button
          className="secondary"
          disabled={data.special.length >= 100}
          onClick={() => update({ special: [...data.special, { date: '', hours: '' }] })}
        >
          {translate('添加日期')}
        </button>
      </div>
      <small>{translate('覆盖当天堂食和网页营业。留空为全天休息，多段用英文逗号分隔。')}</small>
      {data.special.map((v, i) => (
        <div key={i} className="row gap-2">
          <input
            aria-label={translate('日期')}
            type="date"
            value={v.date}
            onChange={(e) =>
              update({
                special: data.special.map((r, j) => (j === i ? { ...v, date: e.target.value } : r)),
              })
            }
          />
          <input
            aria-label={translate('当日营业时段')}
            className="flex-1"
            placeholder="10:00-14:00,17:00-21:00"
            maxLength={160}
            value={v.hours}
            onChange={(e) =>
              update({
                special: data.special.map((r, j) => (j === i ? { ...v, hours: e.target.value } : r)),
              })
            }
          />
          <button
            className="secondary"
            onClick={() => update({ special: data.special.filter((_, j) => i !== j) })}
          >
            {translate('移除')}
          </button>
        </div>
      ))}
    </>
  )
}
function Preferences({ limited = false }: { limited?: boolean }) {
  const p = usePreferences()
  return (
    <>
      <div className="setting-note">{translate('仅影响本终端，即时生效并记住选择')}</div>
      {(
        [
          [
            'language',
            '界面语言',
            [
              ['zh', '简体中文'],
              ['tw', '繁體中文'],
              ['en', 'English'],
            ],
          ],
          [
            'dish',
            '菜名显示',
            [
              ['both', '双语'],
              ['zh', '中文'],
              ['en', '英文'],
            ],
          ],
          [
            'clock',
            '时间格式',
            [
              ['12', '12 h'],
              ['24', '24 h'],
            ],
          ],
          [
            'date',
            '日期格式',
            [
              ['ymd', 'YYYY-MM-DD'],
              ['mdy', 'MM/DD/YYYY'],
              ['dmy', 'DD/MM/YYYY'],
            ],
          ],
        ] as const
      )
        .filter(([k]) => !limited || k === 'language')
        .map(([k, title, items]) => (
          <div key={k}>
            <h3>{translate(title)}</h3>
            <div className="pref-options">
              {items.map(([value, label]) => (
                <button
                  className={p[k] === value ? 'primary' : 'secondary'}
                  aria-pressed={p[k] === value}
                  key={value}
                  onClick={() => changePref({ [k]: value })}
                >
                  {translate(label)}
                </button>
              ))}
            </div>
          </div>
        ))}
    </>
  )
}
function Rate({
  label,
  value,
  change,
}: {
  label: string
  value: number | null
  change: (v: number | null) => void
}) {
  const [raw, set] = useState(value === null ? '' : String(value / 1000))
  return (
    <label>
      {translate(label)}
      <input
        inputMode="decimal"
        placeholder="0.000"
        value={raw}
        onChange={(e) => {
          const s = e.target.value
          set(s)
          change(!s ? null : /^\d{1,3}(\.\d{0,3})?$/.test(s) ? Math.round(Number(s) * 1000) : -1)
        }}
      />
    </label>
  )
}
function identity(p: { code: string; id?: string; productId?: string }) {
  return p.id ?? p.productId ?? 'pine-' + p.code
}
function assignment(d: Settings, productId: string) {
  const group = d.rules.find((r) => r.productId === productId)?.group
  return !group
    ? translate('跟随默认')
    : group === 'fixed'
      ? translate('独立税率')
      : group === 'menu'
        ? translate('菜单税率')
        : group === 'exempt'
          ? translate('免税')
          : d.groups.find((g) => g.id === group)?.name
}
function Taxes({ data, update, api }: Form & { api: Store }) {
  const state = api.state!
  const [chosen, select] = useState<string[]>([])
  const [group, setGroup] = useState('')
  const [rate, setRate] = useState<number | null>(0)
  const [amount, amountSet] = useState('10.00')
  const products = state.catalog.history.at(-1)?.products ?? state.menu
  const base = (p: (typeof products)[number]) =>
    state.catalog.history.length ? (p.tax ?? state.store.taxBps) : state.store.taxBps
  const sample = Number(amount)
  const cents = Math.round(sample * 100)
  const invalid = settingsIssue(data)
  const valid = /^\d{1,6}(\.\d{0,2})?$/.test(amount) && !invalid
  const sampleProduct = products.find((p) => chosen.includes(p.code))
  const useMenu = group === 'menu' || (!group && data.defaultRate === null)
  const preview = useMenu
    ? sampleProduct
      ? Math.round(base(sampleProduct) * 10)
      : null
    : group === 'fixed'
      ? rate
      : group === 'exempt'
        ? 0
        : (data.groups.find((g) => g.id === group)?.rate ?? data.defaultRate)
  const tax =
    valid && preview !== null && preview >= 0 && preview <= 100000 ? taxCents(cents, preview / 10) : null
  function assign() {
    const selected = products.filter((p) => chosen.includes(p.code))
    const keep = data.rules.filter((r) => !selected.some((p) => identity(p) === r.productId))
    update({
      rules: group
        ? [
            ...keep,
            ...selected.map((p) => ({
              code: p.code,
              productId: identity(p),
              group,
              rate: group === 'fixed' ? rate! : 0,
            })),
          ]
        : keep,
    })
    select([])
  }
  return (
    <>
      <div className="setting-fields">
        <Rate
          label="默认税率（%）"
          value={data.defaultRate}
          change={(defaultRate) => update({ defaultRate })}
        />
        <label>
          {translate('试算金额（USD）')}
          <input inputMode="decimal" value={amount} onChange={(e) => amountSet(e.target.value)} />
        </label>
      </div>
      <div className="setting-note">
        {tax === null ? (
          translate(!valid ? '请核对试算金额与设置' : '默认税率留空时按菜单税率计税')
        ) : (
          <>
            {useMenu && sampleProduct?.code} {preview! / 1000}% · {translate('税额')} {money(tax)}{' '}
            {translate('· 含税合计')} {money(cents + tax)}
          </>
        )}
      </div>
      <small>{translate('默认税率作用于未分配商品，最多三位小数。菜单税率可单独保留。')}</small>
      <div className="row">
        <h2>{translate('税率分组')}</h2>
        <button
          className="secondary"
          disabled={data.groups.length >= 50}
          onClick={() =>
            update({ groups: [...data.groups, { id: crypto.randomUUID(), name: '', rate: 0 }] })
          }
        >
          {translate('新建分组')}
        </button>
      </div>
      {data.groups.map((g) => (
        <div key={g.id} className="row gap-2">
          <label>
            {translate('分组名称')}
            <input
              maxLength={160}
              value={g.name}
              onChange={(e) =>
                update({
                  groups: data.groups.map((v) => (v.id === g.id ? { ...v, name: e.target.value } : v)),
                })
              }
            />
          </label>
          <Rate
            label="税率（%）"
            value={g.rate}
            change={(n) =>
              update({ groups: data.groups.map((v) => (v.id === g.id ? { ...v, rate: n ?? -1 } : v)) })
            }
          />
          <button
            className="secondary"
            onClick={() => {
              if (group === g.id) setGroup('')
              update({
                groups: data.groups.filter((v) => v.id !== g.id),
                rules: data.rules.filter((r) => r.group !== g.id),
              })
            }}
          >
            {translate('移除并跟随默认')}
          </button>
        </div>
      ))}
      <h2>{translate('商品税率')}</h2>
      <div className="tax-tools">
        <button
          className="secondary"
          onClick={() => select(chosen.length === products.length ? [] : products.map((p) => p.code))}
        >
          {translate(chosen.length === products.length ? '取消全选' : '全选')}
        </button>
        <select
          aria-label={translate('批量税率')}
          value={group}
          onChange={(e) => setGroup(e.target.value)}
        >
          <option value="">{translate('跟随默认')}</option>
          <option value="menu">{translate('菜单税率')}</option>
          <option value="exempt">{translate('免税')}</option>
          <option value="fixed">{translate('独立税率')}</option>
          {data.groups.map((g) => (
            <option value={g.id} key={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        {group === 'fixed' && <Rate label="税率（%）" value={rate} change={setRate} />}
        <button
          className="secondary"
          disabled={
            !chosen.length || (group === 'fixed' && (rate === null || rate < 0 || rate > 100000))
          }
          onClick={assign}
        >
          {translate('应用到所选 (')}
          {chosen.length})
        </button>
      </div>
      {products.map((p) => (
        <label className="tax-line" key={p.code}>
          <input
            type="checkbox"
            checked={chosen.includes(p.code)}
            onChange={(e) =>
              select(e.target.checked ? [...chosen, p.code] : chosen.filter((v) => v !== p.code))
            }
          />
          {p.code} · {dishName(p)} <small>{assignment(data, identity(p))}</small>
          <b>{invalid ? '—' : effectiveTax(data, p.code, base(p), identity(p)) / 100}%</b>
        </label>
      ))}
    </>
  )
}
function Diff({ before, after }: { before: Settings; after: Settings }) {
  const format = (k: keyof Settings, d: Settings) => {
    if (k === 'approvalMode')
      return translate(
        d.approvalMode === 'strict'
          ? '严格'
          : d.approvalMode === 'tiered'
            ? '分级'
            : d.approvalMode === 'relaxed'
              ? '宽松'
              : '—',
      )
    if (k === 'logo') return d.logo ? 'Logo' : '—'
    if (k === 'defaultRate') return d[k] === null ? translate('菜单税率') : d[k] / 1000 + '%'
    if (k === 'special')
      return d.special.map((v) => v.date + ' ' + (v.hours || translate('休息'))).join(' / ')
    if (k === 'groups') return d.groups.map((g) => g.name + ' ' + g.rate / 1000 + '%').join(' / ')
    if (k === 'rules')
      return d.rules
        .map(
          (r) =>
            r.code +
            ' ' +
            (r.group === 'fixed'
              ? r.rate / 1000 + '%'
              : r.group === 'exempt'
                ? translate('免税')
                : r.group === 'menu'
                  ? translate('菜单税率')
                  : d.groups.find((g) => g.id === r.group)?.name),
        )
        .join(' / ')
    return String(d[k])
  }
  return (
    <div className="change-list">
      {(Object.keys(fields) as (keyof Settings)[])
        .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
        .map((k) => (
          <p key={k}>
            <b>{translate(fields[k])}</b> {format(k, before) || '—'} → {format(k, after) || '—'}
          </p>
        ))}
    </div>
  )
}
function Versions({ version, restore }: { version: number; restore: (v: Settings) => void }) {
  const station = useStation()
  const history = useQuery({
    queryKey: ['settings-history', version],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await (station?.access ?? fetch)('/api/settings/history', {
        signal,
        cache: 'no-store',
      })
      if (!response.ok) throw Error()
      const { rows, logos }: SettingsHistory = await response.json()
      return rows.map((r) => ({
        ...r,
        data: { ...r.data, logo: r.data.logo ? logos[r.data.logo]! : '' },
      }))
    },
  })
  if (history.isError)
    return <button onClick={() => void history.refetch()}>{translate('重新载入')}</button>
  if (!history.data) return <p>{translate('请稍候')}</p>
  const rows: SettingsVersion[] = history.data
  return (
    <>
      {rows.map((r, i) => (
        <details className="setting-note" key={r.version} open={i === 0}>
          <summary>
            V{r.version} · {r.version ? r.reason : translate('初始配置')}{' '}
            {r.at && stamp(r.at, r.data.zone)}
          </summary>
          <p>
            {r.actor} {r.terminal} {r.approvedBy && translate('· 批准人') + ' ' + r.approvedBy}
          </p>
          {rows[i + 1] && <Diff before={rows[i + 1]!.data} after={r.data} />}
          {i > 0 && (
            <button className="secondary" onClick={() => restore(r.data)}>
              {translate('恢复为新版本')}
            </button>
          )}
        </details>
      ))}
    </>
  )
}
function Clearing({ api }: { api: Store }) {
  const policy = api.state?.dining
  const [pending, setPending] = useState<{ version: number; mode: 'manual' | 'auto' }>()
  if (!policy) return null
  return (
    <section>
      <div className="row">
        <h2>{translate('清台模式')}</h2>
        {(['manual', 'auto'] as const).map((mode) => (
          <button
            key={mode}
            aria-pressed={policy.mode === mode}
            className={policy.mode === mode ? 'primary' : 'secondary'}
            disabled={policy.mode === mode}
            onClick={() => setPending({ version: policy.version, mode })}
          >
            {translate(mode === 'manual' ? '手动清台' : '自动清台')}
          </button>
        ))}
      </div>
      {pending && (
        <div className="mt-3">
          <p>
            {pending.mode === 'auto'
              ? translate('付款后立即释放桌台')
              : translate('付款后保留桌台') + ' · ' + translate('顾客离开后确认清台')}
          </p>
          <p className="setting-note">{translate('只影响之后结清的堂食订单')}</p>
          {pending.version !== policy.version && (
            <p className="warning">{translate('其他终端已更新')}</p>
          )}
          <div className="row">
            <button className="secondary" onClick={() => setPending(undefined)}>
              {translate('取消')}
            </button>
            <button
              className="primary"
              disabled={api.offline || api.busy || !!api.uncertain || pending.version !== policy.version}
              onClick={async () => {
                if (await api.submit({ kind: 'clearMode', ...pending })) setPending(undefined)
              }}
            >
              {translate('确认切换')}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

const sections = [
  ['门店管理', [0, 1, 3, 6]],
  ['收银管理', [7, 8]],
  ['员工与设备', [9, 10, 2, 11, 12]],
  ['系统管理', [13, 14, 15, 4]],
] as const
const items = [
  ...tabs,
  ['核对变更', History],
  ['成本设置', ChartNoAxesCombined],
  ['钱箱管理', Wallet],
  ['支付设置', CreditCard],
  ['员工管理', Users],
  ['设备管理', Monitor],
  ['打印任务', Printer],
  ['厨房配置', ChefHat],
  ['云端连接', Cloud],
  ['系统维护', Wrench],
  ['操作记录', ClipboardList],
] as const
export function SettingsPanel({
  api,
  close,
  leave,
}: {
  api: Store
  close: () => void
  leave: RefObject<((next: () => void) => boolean) | null>
}) {
  const access = useContext(SettingsAccess)
  const body = useRef<HTMLDivElement>(null)
  const [proceed, ask] = useState<() => void>()
  const state = api.state!
  const rows = state.settings
  const [start] = useState(rows?.[0])
  const [revision] = useState(state.catalog.revision)
  const [data, set] = useState(start?.data)
  const memory = api.station ? 'settings-tab:' + api.station.session.employeeId : ''

  const remembered = Number(sessionStorage.getItem(memory))
  const initial =
    access && access.pane !== null && access.pane >= 0
      ? access.pane
      : start?.data.rules.some((r) => r.productId === '')
        ? 3
        : remembered
  const [tab, selectTab] = useState(
    !api.station
      ? initial
      : !api.station.manager ||
          !items[initial] ||
          initial === 5 ||
          (initial === 8 && !state.m7?.simulation)
        ? 0
        : initial,
  )
  function show(index: number) {
    if (memory && index !== 5) {
      sessionStorage.setItem(memory, String(index))
      access?.select(index)
    }
    selectTab(index)
  }
  const consent = useConsent()
  const prefs = usePreferences()
  useLayoutEffect(() => {
    body.current
      ?.closest('.settings')
      ?.querySelector('.setting-tabs [aria-pressed=true]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [tab])

  const dirty = !!data && JSON.stringify(data) !== JSON.stringify(start?.data)
  function protect(next: () => void) {
    if (api.busy || access?.pending) return false
    if (api.station?.manager && (dirty || body.current?.querySelector('[data-unsaved=true]'))) {
      ask(() => next)
      return false
    }
    return true
  }
  useLayoutEffect(() => {
    leave.current = protect
    return () => {
      leave.current = null
    }
  })
  if (api.station && !api.station.manager)
    return (
      <SettingsFrame title={translate('设置')} api={api} close={close}>
        <Preferences limited />
      </SettingsFrame>
    )
  if (!data || !rows || !start)
    return (
      <SettingsFrame title={translate('设置')} api={api} close={close}>
        <p>{translate('请升级门店核心服务后刷新')}</p>
      </SettingsFrame>
    )
  const stale = start.version !== rows[0]?.version || revision !== state.catalog.revision

  const issue = settingsIssue(data)
  const update = (patch: Partial<Settings>) => {
    consent.reset()
    set({ ...data, ...patch })
  }
  const products = state.catalog.history.at(-1)?.products ?? state.menu
  const impacted = issue
    ? []
    : products.flatMap((p) => {
        const base = state.catalog.history.length ? (p.tax ?? state.store.taxBps) : state.store.taxBps
        const before = effectiveTax(start.data, p.code, base, identity(p)),
          after = effectiveTax(data, p.code, base, identity(p))
        return before === after ? [] : [p.code + ' ' + before / 100 + '% → ' + after / 100 + '%']
      })
  async function submit() {
    if (!data || !start) return
    if (await api.submit({ kind: 'settings', data, version: start.version, revision, ...consent.auth }))
      close()
  }
  function switchTo(index: number) {
    if (index === tab) return
    if (tab === 5 && index < 5) {
      show(index)
      return
    }
    const move = () => show(index)
    if (protect(move)) move()
  }
  function menu(index: number) {
    const [label, Icon] = items[index]!
    return (
      <button
        key={index}
        aria-pressed={tab === index}
        className={tab === index ? 'primary' : 'secondary'}
        onClick={() => switchTo(index)}
      >
        <Icon size={17} />
        {translate(index === 2 ? '本机偏好' : label)}
      </button>
    )
  }
  const saveAction = proceed
    ? body.current?.querySelector<HTMLButtonElement>('[data-save]:enabled')
    : null
  const staff =
    tab === 9
      ? 'team'
      : tab === 10
        ? 'devices'
        : tab === 11
          ? 'jobs'
          : tab === 12
            ? 'kitchen'
            : tab === 15
              ? 'audit'
              : undefined
  return (
    <SettingsFrame
      title={translate('设置')}
      api={api}
      close={() => {
        if (api.station) {
          if (protect(close)) close()
        } else if (!dirty || window.confirm(translate('放弃未保存的门店设置？'))) close()
      }}
    >
      <Dialog.Root
        open={!!proceed}
        onOpenChange={(open) => {
          if (!open) ask(undefined)
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="overlay" />
          <Dialog.Content className="modal settings-confirm">
            <Dialog.Title>{translate('有未保存的修改')}</Dialog.Title>
            <Dialog.Description>{translate('离开前请保存或放弃修改')}</Dialog.Description>
            <div className="row">
              <button className="secondary" onClick={() => ask(undefined)}>
                {translate('继续编辑')}
              </button>
              <button
                className="secondary"
                onClick={() => {
                  set(start.data)
                  consent.reset()
                  ask(undefined)
                  proceed?.()
                }}
              >
                {translate('放弃修改')}
              </button>
              {((dirty && !issue && !stale && tab !== 5) || saveAction) && (
                <button
                  className="primary"
                  onClick={() => {
                    ask(undefined)
                    if (dirty) show(5)
                    else saveAction?.click()
                  }}
                >
                  {translate('保存修改')}
                </button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <div className="settings" data-unsaved={dirty}>
        <div className="setting-tabs">
          {api.station
            ? sections.map(([label, indices]) => (
                <div className="setting-group" key={label}>
                  <strong>{translate(label)}</strong>
                  {indices.filter((i) => i !== 8 || state.m7?.simulation).map(menu)}
                </div>
              ))
            : tabs.map(([label, Icon], i) => (
                <button
                  className={tab === i ? 'primary' : 'secondary'}
                  key={label}
                  onClick={() => show(i)}
                >
                  <Icon size={17} />
                  {translate(label)}
                </button>
              ))}
        </div>
        <div
          className={'settings-body' + (tab >= 6 ? ' setting-module' : '')}
          key={tab}
          ref={body}
          onChangeCapture={(e) => {
            const form = (e.target as HTMLElement).closest('.settings-staff form')
            if (form) form.setAttribute('data-unsaved', 'true')
          }}
        >
          {api.station && <h2>{translate(tab === 2 ? '本机偏好' : items[tab]![0])}</h2>}
          {staff && access?.render(staff)}
          {tab === 6 && <M8 section="cost" api={api} close={close} />}
          {tab === 7 && <M8 section="drawers" api={api} close={close} />}
          {tab === 8 && <ReaderSettings api={api} />}
          {tab === 13 && <CloudConnection api={api} />}
          {tab === 14 && (
            <div className="ops-panel">
              <M12 api={api} close={close} />
            </div>
          )}
          {tab === 1 && api.station && <M8 section="settings" api={api} close={close} />}
          {tab === 0 && <Profile data={data} update={update} />}
          {tab === 1 && api.station && (
            <label>
              {translate('改退菜审批模式')}
              <select
                value={data.approvalMode ?? state.store.approvalMode}
                onChange={(e) =>
                  update({ approvalMode: e.target.value as typeof state.store.approvalMode })
                }
              >
                <option value="relaxed">{translate('宽松')}</option>
                <option value="tiered">{translate('分级')}</option>
                <option value="strict">{translate('严格')}</option>
              </select>
            </label>
          )}
          {tab === 1 && <Clearing api={api} />}
          {tab === 1 && <SplitSettings api={api} />}
          {tab === 1 && <ChangeSettings api={api} />}
          {tab === 1 && api.state?.service && <ServiceSettings api={api} policy={api.state.service} />}
          {tab === 1 && <Hours data={data} update={update} />}
          {tab === 2 && (
            <>
              <Preferences />
              <p className="setting-note">
                {stamp(new Date().toISOString(), state.store.zone)} · {prefs.language}
              </p>
            </>
          )}
          {tab === 3 && (
            <>
              {data.rules.some((r) => !r.productId) && (
                <div className="warning">
                  {translate('请重新分配商品税率')} ·{' '}
                  {data.rules
                    .filter((r) => !r.productId)
                    .map((r) => r.code)
                    .join(', ')}
                  <button
                    className="secondary"
                    onClick={() => update({ rules: data.rules.filter((r) => r.productId) })}
                  >
                    {translate('移除并跟随默认')}
                  </button>
                </div>
              )}
              <Taxes data={data} update={update} api={api} />
            </>
          )}
          {tab === 4 && (
            <Versions
              version={rows[0]!.version}
              restore={(v) => {
                update(v)
                show(v.rules.some((r) => !r.productId) ? 3 : 5)
              }}
            />
          )}
          {tab === 5 && (
            <>
              <h2>
                {translate('核对变更 · V')}
                {start.version} → V{start.version + 1}
              </h2>
              <Diff
                before={{ ...start.data, approvalMode: state.store.approvalMode }}
                after={{ ...data, approvalMode: data.approvalMode ?? state.store.approvalMode }}
              />
              <p>
                {translate('税率变更商品')} {impacted.length} · {impacted.join('、')}
              </p>
              <p className="setting-note">
                {translate('保存后同步所有终端。营业中调整时区和切点，下次开日生效。旧订单保留原税额。')}
              </p>
              {consent.form}
            </>
          )}
        </div>
        {tab !== 2 && tab < 6 && (
          <div className="row gap-3">
            <span className={issue || stale ? 'warning' : 'muted'}>
              {translate(
                stale
                  ? '配置已更新，请关闭后重新打开'
                  : issue || (!dirty ? '没有未保存的变更' : '门店共享设置'),
              )}
            </span>
            {tab === 5 ? (
              <button
                className="primary"
                disabled={
                  !dirty || !!issue || stale || !consent.ok || api.busy || api.offline || !!api.uncertain
                }
                onClick={() => void submit()}
              >
                {translate('保存设置')}
              </button>
            ) : (
              <button className="primary" disabled={!dirty || !!issue || stale} onClick={() => show(5)}>
                {translate('核对变更')}
                <ArrowRight size={17} />
              </button>
            )}
          </div>
        )}
      </div>
    </SettingsFrame>
  )
}
