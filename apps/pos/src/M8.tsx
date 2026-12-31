import { t as translate } from './translate.ts'
import { DrawerSettings, type DrawerPolicy } from './DrawerSettings.tsx'
import { useState, useEffect, useRef, type ReactNode } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  RefreshCw,
  Wallet,
  Receipt,
  RotateCcw,
  HandCoins,
  KeyRound,
  Plus,
  ChevronRight,
  CheckCircle2,
  X,
} from 'lucide-react'
import type { Store } from './api.ts'
import { money } from './ui.tsx'
import { stamp, preferences } from './preferences.ts'
import { M8Money } from './M8Money.tsx'
import { M8Handover } from './M8Handover.tsx'
import { approvalNeeded, parseUSD } from './m8-money.ts'
import './m8.css'

export type Shift = {
  id: string
  account: string
  owner: string
  stage: string
  mode: string
  opening?: number
  other?: number
  expected?: number
  difference?: number | null
  blind?: boolean
  opened?: string
  closed?: string
  accepted?: string
  terminal?: string
  threshold?: number
  counts: { actor: string; amount: number; at?: string }[]
  signed?: string
  review?: { owner: string; deadline: string; reason: string }
}
type Employee = { id: string; name: string }
type Entry = {
  approver?: string
  account: string
  shift: string
  kind: string
  amount: number
  reason: string
  ref: string
  actor: string
  attachment: string
  at: string
  category?: string
}
type View = {
  drawerPolicy?: DrawerPolicy
  names?: Record<string, string>
  day?: string
  days: { id: string; date: string; closed: string | null }[]
  revision: number
  sealed?: boolean
  blind?: boolean
  legacy?: boolean
  balances: Shift[]
  employees?: Employee[]
  schedule?: { revision: number; mode: string; time: string }
  template?: { revision: number; mode: string; blind: boolean; owner: string; threshold: number }
  payments?: {
    id: string
    method: string
    kind: string
    actor: string
    at: string
    device: string
    terminal: string
    amount: number
    orders: string[]
    shares: { billId: string }[]
    shift: string | null
  }[]
  entries?: Entry[]
  tips?: { id: string; actor: string; amount: number; assigned?: { method: string; owner: string } }[]
  guests: number
  net: number
  sales: number
  expenses: number
  cost: number | null
  covered: number
  missing: number
  pending?: string[]
  dishes: {
    orderId: string
    code: string
    category: string
    source: string
    server: string
    net: number
    discount: number
    cost: number | null
  }[]
  external?: { paymentId: string; external: number }[]
  delivery?: { id: string; actor: string; amount: number; at: string }[]
}
type Command = {
  drawers?: DrawerPolicy['drawers']
  allowServer?: boolean
  drawerRevision?: number
  id: string
  revision: number
  action: string
  day: string
  account?: string
  amount?: number
  mode?: string
  reason?: string
  owner?: string
  target?: string
  reference?: string
  category?: string
  attachment?: string
  blind?: boolean
  threshold?: number
  similarTo?: string
}
const labels: Record<string, string> = {
  opening: '备用金',
  open: '开班',
  deposit: '存入',
  withdraw: '取出',
  expense: '支出',
  packaging: '包装耗材',
  food: '食材采购',
  cleaning: '清洁用品',
  office: '办公用品',
  transfer: '转移',
  drawer: '开箱记录',
  reverse: '冲正',
  tip: '小费去向',
  rate: '成本标准',
  schedule: '开业设置',
  drawers: '钱箱配置',
  collect: '服务员代收',
  cash: '现金',
  offset: '抵扣代收',
  payroll: '工资待付',
  card: '银行卡',
  void: '撤销',
  refund: '退款',
  charge: '收款',
  purchase: '采购',
  transport: '交通运输',
  repair: '设备维修',
  other: '其他支出',
  shared: '共享钱箱',
  station: '本工位钱箱',
  server: '服务员代收',
  active: '当班',
  counting: '清点中',
  review: '待复核',
  handoff: '待交接',
  done: '已交接',
  store: '门店成本率',
  category: '分类成本率',
  item: '单品定额',
  scheduled: '定时开业',
  manual: '手动开业',
  count: '实点',
  sign: '签字',
  accept: '接班',
}
const title = (s: string) =>
  s.startsWith('reverse-')
    ? translate('冲正 · ') + translate(labels[s.slice(8)])
    : translate(labels[s] ?? s)
const dollars = (n: number) => (n < 0 ? '−' : '') + money(Math.abs(n))
const actionTitle = (key: string) =>
  key === 'drawer'
    ? translate('登记开箱')
    : key === 'tip'
      ? translate('发放小费')
      : key === 'transfer'
        ? translate('钱箱转移')
        : title(key)
const actions = {
  deposit: ArrowDownLeft,
  withdraw: ArrowUpRight,
  expense: Receipt,
  transfer: ArrowLeftRight,
  tip: HandCoins,
  drawer: KeyRound,
}
const cashAction = (a: string) => Object.hasOwn(actions, a) || a === 'reverse' || a === 'packaging'
const errors: Record<string, string> = {
  FORBIDDEN: '没有权限，请联系经理',
  DRAWER_NAME: '钱箱名称重复，请修改',
  DRAWER_BINDING: '请检查钱箱是否启用、工位绑定及代收权限',
  DRAWER_BUSY: '请先完成所有交班',
  DRAWER_CHANGED: '配置已更新，请关闭后重新开班',
  INVALID: '请检查输入内容',
  INVALID_AMOUNT: '请检查金额或余额',
  VERSION_CONFLICT: '数据已更新，请刷新后核对',
  DAY_CLOSED: '营业日已结束',
  INVALID_STATE: '请核对当前班次、余额和原流水',
  NO_SHIFT: '请先开班',
  COMMAND_MISMATCH: '操作编号冲突，请联系经理',
  APPROVAL_REQUIRED: '请重新申请经理批准',
}
const ownerName = (people: Employee[], id?: string) => {
  const p = people.find((e) => e.id === id)
  if (!p) return translate('未指定或已停用')
  return p.name + (people.some((e) => e.name === p.name && e.id !== id) ? ' · ' + p.id.slice(-4) : '')
}
function reversible(v: View, s?: Shift) {
  if (!s || s.stage !== 'active') return []
  const entries = v.entries ?? []
  const active = new Map(v.balances.filter((b) => b.stage === 'active').map((b) => [b.id, b]))
  const blocked = new Set<string>()
  for (const e of entries) {
    if (e.kind.startsWith('reverse-')) blocked.add(e.attachment)
    // A transfer can only be undone while both legs can be reversed.
    const source = active.get(e.shift)
    if (!source || (e.amount > 0 && source.expected !== undefined && source.expected < e.amount))
      blocked.add(e.ref)
  }
  return entries.filter(
    (e) =>
      e.shift === s.id &&
      ['deposit', 'expense', 'packaging', 'transfer', 'withdraw'].includes(e.kind) &&
      !blocked.has(e.ref),
  )
}
function reviewLines(c: Command, v: View, people: Employee[]) {
  const s = v.balances.find((b) => b.account === c.account && b.stage !== 'done')
  const old = reversible(v, s).find((e) => e.ref === c.reference)
  const tip = v.tips?.find((t) => t.id === c.reference)
  const n = c.amount ?? 0
  const delta =
    c.action === 'deposit'
      ? n
      : c.action === 'reverse'
        ? -(old?.amount ?? 0)
        : c.action === 'tip'
          ? c.mode === 'payroll'
            ? 0
            : -(tip?.amount ?? 0)
          : -n
  return [
    c.account && translate('钱箱 · ') + c.account,
    c.owner && translate('责任员工 · ') + ownerName(people, c.owner),
    c.mode && title(c.mode),
    c.action === 'packaging' ? title('packaging') : c.category && title(c.category),
    c.target && translate('目标 · ') + c.target,
    c.blind !== undefined &&
      (c.blind ? translate('盲点') : translate('明点')) +
        translate(' · 复点阈值 ') +
        dollars(c.threshold ?? 0),
    c.amount !== undefined &&
      (c.action === 'rate' && c.mode !== 'item' ? (n / 100).toFixed(2) + '%' : dollars(n)),
    old && translate('原流水 · ') + title(old.kind) + ' ' + dollars(old.amount) + ' · ' + old.reason,
    tip && translate('原小费 · ') + dollars(tip.amount) + ' · ' + ownerName(people, tip.actor),
    c.reference && translate('原编号 · ') + c.reference,
    s?.expected !== undefined &&
      !(s.blind && !s.counts.length) &&
      cashAction(c.action) &&
      translate('理论余额') + ' · ' + dollars(s.expected) + ' → ' + dollars(s.expected + delta),
    c.reason && translate('原因 · ') + c.reason,
    c.attachment && translate('凭证 · ') + c.attachment,
  ].filter((line): line is string => typeof line === 'string' && !!line)
}
type EditorProps = {
  original: Entry | undefined
  action: string
  v: View
  shift: Shift | undefined
  people: Employee[]
  me: string
  submit: (c: Command) => void
  cancel: () => void
}
function Editor({ original, action, v, shift, people, me, submit, cancel }: EditorProps) {
  const [value, set] = useState('')
  const [mode, setMode] = useState(
    action === 'rate'
      ? 'store'
      : action === 'tip'
        ? 'payroll'
        : action === 'schedule'
          ? (v.schedule?.mode ?? 'manual')
          : '',
  )
  const [error, warn] = useState('')
  const [reason, setReason] = useState('')
  const cash = ['deposit', 'withdraw', 'expense', 'packaging', 'transfer'].includes(action)
  const rate = action === 'rate'
  const targets = v.balances.filter((s) => s.stage === 'active' && s.id !== shift?.id)
  const owner = (
    <label>
      {translate('责任员工')}{' '}
      <select required name="owner" defaultValue={me}>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {ownerName(people, p.id)}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const data = Object.fromEntries(
          [...new FormData(e.currentTarget)].map(([k, x]) => [k, String(x).trim()]).filter(([, x]) => x),
        )
        const amount = parseUSD(value)
        if (
          (cash || rate) &&
          (amount === undefined ||
            (cashAction(action) && amount === 0) ||
            (rate && mode !== 'item' && amount > 10000))
        )
          return warn(translate('请核对金额或百分比'))
        if (cashAction(action) && !data.reason) return warn(translate('请填写原因'))
        const setting = action === 'schedule'
        const cmd: Command = {
          action,
          id: crypto.randomUUID(),
          day: setting ? 'policy' : (v.day ?? 'new'),
          revision: action === 'schedule' ? (v.schedule?.revision ?? 0) : v.revision,
          ...(cashAction(action) && shift ? { account: shift.account } : {}),
          ...data,
        }
        if (rate || action === 'tip' || action === 'schedule') cmd.mode = mode
        if (cash || rate) cmd.amount = amount!
        if (action === 'expense' && cmd.category === 'packaging') {
          cmd.action = 'packaging'
          delete cmd.category
        }
        if (action === 'reverse') {
          if (
            !original ||
            !reversible(v, shift).some((row) => row.ref === original.ref && row.shift === original.shift)
          )
            return warn(translate('请核对当前班次、余额和原流水'))
          cmd.reference = original.ref
        }
        submit(cmd)
      }}
    >
      {action === 'schedule' && (
        <>
          <label>
            {translate('开业方式')}{' '}
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="manual">{translate('手动开业')}</option>
              <option value="scheduled">{translate('定时开业')}</option>
            </select>
          </label>
          <label>
            {translate('门店时间')}{' '}
            <input type="time" name="target" defaultValue={v.schedule?.time ?? '08:00'} required />
          </label>
        </>
      )}
      {rate && (
        <>
          <label>
            {translate('成本口径')}{' '}
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value)
                set('')
              }}
            >
              <option value="store">{translate('门店成本率')}</option>
              <option value="category">{translate('分类成本率')}</option>
              <option value="item">{translate('单品定额')}</option>
            </select>
          </label>
          {mode !== 'store' && (
            <label>
              {mode === 'item' ? translate('单品编码') : translate('分类编码')}
              <input name="target" required maxLength={100} />
            </label>
          )}
          {mode !== 'item' && (
            <label>
              {translate('成本率（%）')}{' '}
              <input
                inputMode="decimal"
                value={value}
                onChange={(e) => set(e.target.value)}
                required
                placeholder="0–100"
              />
            </label>
          )}
        </>
      )}
      {action === 'expense' && (
        <label>
          {translate('支出分类')}{' '}
          <select name="category" aria-label={translate('支出分类')}>
            {['food', 'packaging', 'cleaning', 'repair', 'office', 'transport', 'other'].map((k) => (
              <option key={k} value={k}>
                {title(k)}
              </option>
            ))}
          </select>
        </label>
      )}
      {action === 'transfer' && (
        <label>
          {translate('转入账户')}{' '}
          <select name="target" required>
            <option value="">{translate('请选择另一当班钱箱')}</option>
            {targets.map((s) => (
              <option key={s.id} value={s.account}>
                {s.account} · {ownerName(people, s.owner)}
              </option>
            ))}
          </select>
        </label>
      )}
      {action === 'reverse' && (
        <p>
          {translate('原流水 · ')}
          {original &&
            [
              title(original.kind),
              original.category && title(original.category),
              dollars(original.amount),
              original.reason,
              original.ref.slice(-6),
            ]
              .filter(Boolean)
              .join(' · ')}
        </p>
      )}
      {action === 'tip' && (
        <>
          <label>
            {translate('原小费')}{' '}
            <select name="reference" required>
              <option value="">{translate('选择未分配小费')}</option>
              {v.tips
                ?.filter((t) => !t.assigned)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {ownerName(people, t.actor)} · {dollars(t.amount)} · {t.id.slice(-6)}
                  </option>
                ))}
            </select>
          </label>
          {owner}
          <label>
            {translate('去向')}{' '}
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="payroll">{translate('工资待付')}</option>
              <option value="cash">{translate('当班发放')}</option>
              {shift?.mode === 'server' && <option value="offset">{translate('抵扣代收')}</option>}
            </select>
          </label>
        </>
      )}
      {(cash || (rate && mode === 'item')) && <M8Money label="金额" value={value} onChange={set} />}
      {cashAction(action) && (
        <>
          <label>
            {translate('原因')}{' '}
            <input
              required
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={160}
              placeholder={translate('填写业务原因')}
            />
          </label>
          {action === 'drawer' && (
            <div className="m85-reasons">
              {['兑换零钱', '整理现金', '经理检查'].map((r) => (
                <button key={r} type="button" onClick={() => setReason(translate(r))}>
                  {translate(r)}
                </button>
              ))}
            </div>
          )}
          {action !== 'reverse' && (
            <label>
              {translate('凭证编号（选填）')} <input name="attachment" maxLength={160} />
            </label>
          )}
        </>
      )}
      {error && <p role="alert">{translate(error)}</p>}
      <footer>
        <button type="button" onClick={cancel}>
          {translate('取消')}{' '}
        </button>
        <button className="solid">
          {translate('核对')}
          {actionTitle(action)}
        </button>
      </footer>
    </form>
  )
}

function OpenDrawer({
  row,
  collect,
  people,
  me,
  name,
  cancel,
  submit,
}: {
  row: DrawerPolicy['drawers'][number] | undefined
  collect: boolean
  people: Employee[]
  me: string
  name: (id: string) => string
  cancel: () => void
  submit: (fields: Partial<Command>) => void
}) {
  const [value, set] = useState(row ? String(row.amount / 100) : '0')
  const [owner, choose] = useState(collect ? (people[0]?.id ?? '') : me)
  const amount = parseUSD(value)
  if (!row && !collect)
    return <p role="alert">{translate('本工位没有可开班的钱箱，请核对设置或当前班次。')}</p>
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (amount !== undefined && owner)
          submit({
            account:
              row?.account ??
              '代收 · ' +
                (people.find((p) => p.id === owner)?.name ?? '').slice(0, 72) +
                ' · ' +
                owner.slice(-6),
            owner,
            amount,
            mode: collect ? 'server' : row?.terminal ? 'station' : 'shared',
            blind: row?.blind ?? false,
            threshold: row?.threshold ?? 0,
          })
      }}
    >
      {collect ? (
        <label>
          {translate('代收员工')}{' '}
          <select value={owner} onChange={(e) => choose(e.target.value)}>
            {people.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          <b className="m8-line">
            {row?.account} · {row?.terminal ? translate('本工位') : translate('全店共享')}
          </b>
          <div>
            {translate('责任员工 ·')} {name(owner)}
          </div>
        </>
      )}
      <div>
        {translate('清点方式 ·')} {row?.blind ? translate('盲点') : translate('明点')}{' '}
        {translate('· 复点阈值')} {dollars(row?.threshold ?? 0)}
      </div>
      <M8Money label="实际备用金" value={value} onChange={set} />
      <footer>
        <button type="button" onClick={cancel}>
          {translate('取消')}{' '}
        </button>
        <button className="solid" disabled={amount === undefined || !owner}>
          {translate('确认开班')}{' '}
        </button>
      </footer>
    </form>
  )
}
function readJournal(key: string): Command | undefined {
  const saved = localStorage.getItem(key)
  return saved ? (JSON.parse(saved) as Command) : undefined
}
export function M8({
  api,
  close,
  section = 'cash',
  covered = false,
  report,
}: {
  api: Store
  close: () => void
  covered?: boolean
  section?: 'cost' | 'drawers' | 'cash' | 'settings' | 'reports'
  report?: string
}) {
  const station = api.station!
  const me = station.session.employeeId
  const manager = station.manager
  const key = 'm8:' + station.session.deviceId + ':' + me
  const [v, show] = useState<View>()
  const [pending, hold] = useState(() => readJournal(key))
  const [retry, allow] = useState(false)
  const [busy, block] = useState(false)
  const lock = useRef(false)
  const [error, fail] = useState('')
  const [notice, notify] = useState('')
  const [task, edit] = useState('')
  const [review, check] = useState<Command>()
  const [which, pick] = useState('')
  const [tab, browse] = useState('流水')
  const [openingsOnly, filterOpenings] = useState(false)
  const [wizard, guide] = useState(() => sessionStorage.getItem(key + '-blind') ?? '')
  const [date, choose] = useState('')
  const sequence = useRef(0)
  const call = async (payload: unknown, approvalId?: string) =>
    station.access('/api/m8', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(approvalId ? { 'X-Approval-Id': approvalId } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    })
  async function load(day = date) {
    const order = ++sequence.current
    try {
      const r = await call({ action: 'view', day: day || undefined })
      if (!r.ok) throw Error()
      const result: View = await r.json()
      if (order === sequence.current && station.current()) {
        show(result)
        choose(day)
        if (!result.blind && !api.blind) sessionStorage.removeItem(key + '-blind')
      }
    } catch {
      if (order === sequence.current) fail(translate('无法刷新钱箱，请检查连接后重试'))
    }
  }
  useEffect(() => {
    if (!covered) void load('')
  }, [key, section, covered])
  const employees = v?.employees ?? []
  const names = Object.entries(v?.names ?? {}).map(([id, name]) => ({ id, name }))
  const people = names.length ? names : employees
  const name = (id: string) => ownerName(people, id)
  const shifts = v?.balances ?? []
  const active = shifts.filter((s) => s.stage !== 'done')
  const s =
    active.find((b) => b.id === which) ??
    active.find((b) => b.account === api.state?.drawer?.account) ??
    active.find((b) => b.owner === me) ??
    active[0]
  const policy = v?.drawerPolicy
  const terminal = 'POS-' + station.session.deviceId
  const matched = policy?.drawers.find((r) => r.enabled && (!r.terminal || r.terminal === terminal))
  const occupied = active.find(
    (b) => b.mode !== 'server' && (!matched?.terminal || b.mode === 'shared' || b.terminal === terminal),
  )
  const canOpen = matched && !occupied && !active.some((b) => b.account === matched.account)
  const collectors = employees.filter(
    (e) => !active.some((b) => b.mode === 'server' && b.owner === e.id),
  )
  const blind = v?.blind || api.blind
  const hand = blind
    ? shifts.find((b) => b.owner === me && b.stage === 'counting')
    : shifts.find((b) => b.id === wizard)
  const hidden = (b: Shift) =>
    b.expected === undefined || !!(b.blind && !b.counts.length && b.owner === me)
  const time = (t: string) => stamp(t, api.state?.store.zone ?? 'UTC')
  const available = !!v?.day && !v.sealed && !api.offline && !pending && !busy
  const [original, setOriginal] = useState<Entry>()
  const begin = (action: string, row?: Entry) => {
    setOriginal(row)
    edit(action)
    check(undefined)
    fail('')
    notify('')
  }
  const clear = () => {
    localStorage.removeItem(key)
    hold(undefined)
    allow(false)
  }
  async function success(c: Command) {
    const balance =
      v &&
      v.revision === c.revision &&
      reviewLines(c, v, people).find((l) => l.startsWith(translate('理论余额')))
    if (c.action === 'count' && hand && blind) sessionStorage.setItem(key + '-blind', hand.id)
    clear()
    begin('')
    if (c.action !== 'drawer') filterOpenings(false)
    notify(translate('已登记 · ') + title(c.action) + (balance ? ' · ' + balance : ''))
    if (c.action === 'open') {
      pick(c.id)
      browse('流水')
    }
    if (api.blind && c.action === 'count') {
      close()
      return
    }
    await load()
    await api.refresh()
  }
  async function send(c: Command, lookup = false) {
    if (!v || lock.current || !station.current()) return
    lock.current = true
    block(true)
    fail('')
    notify('')
    allow(false)
    try {
      const previous = readJournal(key)
      if (previous && previous.id !== c.id) {
        hold(previous)
        return
      }
      if (lookup) {
        const r = await call({ action: 'receipt', id: c.id })
        if (!r.ok) throw Error()
        const receipt = await r.json()
        if (receipt.found === true) await success(c)
        else if (receipt.found === false) allow(true)
        return
      }
      const approvalId = approvalNeeded(c.action, c.amount ?? 0)
        ? await api.approvalFlow.request({
            route: 'm8',
            body: JSON.stringify(c),
            scopes: ['manager'],
            title: title(c.action),
            lines: reviewLines(c, v, people),
            fresh: () => station.current(),
          })
        : undefined
      if (!station.current()) return
      if (approvalNeeded(c.action, c.amount ?? 0) && !approvalId) {
        fail(translate('尚未获经理批准'))
        return
      }
      localStorage.setItem(key, JSON.stringify(c))
      hold(c)
      const response = await call(c, approvalId)
      const result = await response.json()
      if (response.ok && result.ok) {
        await success(c)
        return
      }
      if (response.status >= 500 || response.ok) throw Error()
      clear()
      if (result.error === 'SIMILAR' && result.ref) {
        check({ ...c, id: crypto.randomUUID(), similarTo: result.ref })
        return
      }
      fail(
        c.action === 'open' && ['INVALID_STATE', 'VERSION_CONFLICT'].includes(result.error)
          ? translate('开班未完成，已重新查询班次。请核对钱箱模式、名称和责任员工。')
          : (translate(errors[result.error]) ?? translate('登记失败，请核对班次、金额与操作权限')),
      )
      check(undefined)
      await load()
    } catch {
      fail(translate('无法确认结果，请检查本机存储和网络后核对原操作'))
    } finally {
      lock.current = false
      block(false)
    }
  }
  const toolbar = (
    <div className="m8-head">
      <h2>
        {section === 'cash'
          ? translate('钱箱')
          : section === 'drawers'
            ? translate('钱箱管理')
            : section === 'settings'
              ? translate('营业设置')
              : translate(report)}
      </h2>
      {section === 'reports' && v && (
        <select
          aria-label={translate('营业日')}
          value={date}
          onChange={(e) => void load(e.target.value)}
        >
          <option value="">{translate('最近营业日')}</option>
          {v.days.map((d) => (
            <option key={d.id} value={d.id}>
              {d.date} · {d.closed ? translate('已封存') : translate('营业中')}
            </option>
          ))}
        </select>
      )}
      {v?.day && section !== 'reports' && (
        <span>
          {v.days.find((d) => d.id === v.day)?.date} ·{' '}
          {v.sealed ? translate('已封存') : translate('营业中')}
        </span>
      )}
      <button
        disabled={busy}
        onClick={() => {
          fail('')
          void load()
          void api.refresh()
        }}
      >
        <RefreshCw size={17} />
        {translate('刷新')}{' '}
      </button>
      {blind ? (
        <button onClick={station.lock}>{translate('锁屏')}</button>
      ) : (
        <button aria-label={translate('返回')} onClick={close}>
          <X size={20} />
        </button>
      )}
    </div>
  )
  const message = error ? (
    <div role="alert" className="m8-error">
      {translate(error)}
    </div>
  ) : notice ? (
    <div role="status" className="m8-ok">
      <CheckCircle2 size={18} />
      {notice}
    </div>
  ) : null
  const recovery = pending && !busy && (
    <div className="m8-error">
      <b>
        {title(pending.action)} · {pending.account} ·{' '}
        {pending.amount === undefined ? '' : dollars(pending.amount)}
      </b>
      {retry ? translate('未找到回执，请使用原编号重试。') : translate('结果未知，核对前请勿重复登记。')}
      <button disabled={!v || busy} onClick={() => void send(pending, !retry)}>
        {retry ? translate('用原号重试') : translate('核对原操作')}
      </button>
    </div>
  )
  let content: ReactNode
  if (!v) content = translate('正在读取钱箱…')
  else if (hand)
    content = (
      <M8Handover
        shift={hand}
        zone={api.state?.store.zone}
        simulation={api.state?.m7?.simulation}
        employees={employees}
        me={me}
        manager={manager}
        busy={busy || !!pending}
        pending={v.pending ?? []}
        submit={(action, extra) =>
          send({
            action,
            ...extra,
            day: v.day!,
            account: hand.account,
            id: crypto.randomUUID(),
            revision: v.revision,
          })
        }
        close={() => {
          guide('')
          if (blind) close()
        }}
        openNext={() => {
          guide('')
          begin('open')
        }}
      />
    )
  else if (blind) content = translate('正在核对清点进度，请刷新')
  else if (section === 'drawers' && policy)
    content = (
      <DrawerSettings
        key={policy.revision}
        policy={policy}
        current={terminal}
        locked={
          station.session.role !== 'owner'
            ? translate('仅店主可以修改钱箱配置')
            : active.length
              ? translate('请先完成所有钱箱交班，再修改配置')
              : busy || pending || api.offline
                ? translate('请等待操作完成并保持在线')
                : ''
        }
        save={(drawers, allowServer) =>
          void send({
            id: crypto.randomUUID(),
            action: 'drawers',
            day: 'policy',
            revision: policy.revision,
            drawers,
            allowServer,
          })
        }
      />
    )
  else if (section === 'settings' || section === 'cost')
    content = (
      <div className="m8-options">
        {(section === 'cost' ? ['rate'] : ['schedule']).map((a) => (
          <button
            key={a}
            aria-label={actionTitle(a)}
            disabled={busy || !!pending || (a === 'rate' && !available)}
            onClick={() => begin(a)}
          >
            <b aria-hidden="true">{actionTitle(a)}</b>
            <ChevronRight size={20} />
            <small>
              {a === 'schedule'
                ? title(v.schedule?.mode ?? 'manual') +
                  ' ' +
                  (v.schedule?.mode === 'scheduled' ? v.schedule?.time : '')
                : available
                  ? translate('门店、分类与单品')
                  : translate('营业中可设置')}
            </small>
          </button>
        ))}
      </div>
    )
  else if (section === 'reports')
    content = !v.day ? (
      translate('暂无营业日')
    ) : (
      <Reports v={v} report={report ?? ''} people={people} time={time} />
    )
  else {
    const showBalance = s && !hidden(s)
    const entries = (v.entries ?? []).filter((e) => !s || e.shift === s.id)
    const eligible = new Set(
      available && (manager || station.session.role === 'cashier')
        ? reversible(v, s).map((e) => e.ref)
        : [],
    )
    const ledger = [
      ...entries,
      ...(v.payments ?? [])
        .filter((p) => p.method === 'cash' && (!s || p.shift === s.id))
        .map((p) => ({
          ...p,
          ref: p.id,
          reason: '现金交易',
          category: '',
          attachment: '',
          account: shifts.find((b) => b.id === p.shift)?.account ?? '',
          approver: '',
        })),
    ].sort((a, b) => b.at.localeCompare(a.at))
    content = (
      <>
        <div className="m8-overview">
          <div className="m8-balance">
            <div>
              <Wallet size={22} />
              {s ? title(s.mode) : translate('营业钱箱')} · {s ? title(s.stage) : translate('未开班')}
            </div>
            {active.length > 1 ? (
              <select
                aria-label={translate('当前钱箱')}
                value={s?.id}
                onChange={(e) => {
                  pick(e.target.value)
                  notify('')
                }}
              >
                {active.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.account}
                  </option>
                ))}
              </select>
            ) : (
              <b>{s?.account ?? (available ? translate('请先开班') : translate('请先开业'))}</b>
            )}
            <strong>{showBalance ? dollars(s.expected!) : '——'}</strong>
            <small>
              {s
                ? name(s.owner) +
                  ' · ' +
                  (showBalance ? '理论余额' : s.blind ? translate('盲点') : translate('余额受限'))
                : v.legacy
                  ? translate('旧营业日 · 兼容模式')
                  : translate('开班后可登记现金')}
            </small>
            <div>
              {s && (
                <button
                  disabled={!available}
                  onClick={() => {
                    guide(s.id)
                    notify('')
                    fail('')
                  }}
                >
                  {translate('交班')} <ChevronRight size={17} />
                </button>
              )}
              {manager && canOpen && (
                <button disabled={!available} onClick={() => begin('open')}>
                  <Plus size={18} />
                  {translate('开班')}{' '}
                </button>
              )}
              {manager && policy?.allowServer && (
                <button disabled={!available || !collectors.length} onClick={() => begin('collect')}>
                  {translate('服务员代收')}{' '}
                </button>
              )}
              {manager && !matched && !s && (
                <small>{translate('本工位未绑定启用的钱箱，请在设置 → 钱箱管理中配置')}</small>
              )}
            </div>
          </div>
          <div className="m8-actions">
            {Object.entries(actions).map(([a, Icon]) => (
              <button
                key={a}
                aria-label={actionTitle(a)}
                disabled={
                  !available ||
                  s?.stage !== 'active' ||
                  (!manager &&
                    (station.session.role !== 'cashier' ||
                      !['expense', 'packaging', 'reverse', 'transfer'].includes(a)))
                }
                onClick={() => begin(a)}
              >
                <Icon size={25} />
                {actionTitle(a)}
              </button>
            ))}
          </div>
        </div>
        {showBalance && s.opening !== undefined && s.other !== undefined && (
          <p className="m8-breakdown">
            {translate('备用金')} {dollars(s.opening)} {translate('· 现金净收')}{' '}
            {dollars(s.expected! - s.opening - s.other)}
            {translate('· 其他收支')} {dollars(s.other)}
          </p>
        )}
        <div className="m8-tabs">
          {['流水', '小费', '班次', '交接'].map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                browse(t)
                filterOpenings(false)
              }}
            >
              {translate(t)}
            </button>
          ))}
          {tab === '流水' && (
            <select
              aria-label={translate('流水类型')}
              value={openingsOnly ? 'drawer' : 'all'}
              onChange={(e) => filterOpenings(e.target.value === 'drawer')}
            >
              <option value="all">{translate('全部流水')}</option>
              <option value="drawer">{translate('开箱记录')}</option>
            </select>
          )}
        </div>
        <div className="m8-list" data-empty={translate('暂无记录')}>
          {tab === '流水' ? (
            s && hidden(s) && s.blind ? (
              '盲点期间隐藏流水'
            ) : (
              ledger
                .filter((e) => !openingsOnly || e.kind === 'drawer')
                .map((e, i) => (
                  <div key={i}>
                    <span>
                      {time(e.at)} · {e.account}
                    </span>
                    <b>
                      {title(e.kind)} {e.category && title(e.category)}
                    </b>
                    <span>
                      {name(e.actor)} · {e.reason} {e.attachment && ' · ' + e.attachment}{' '}
                      {e.approver && translate(' · 批准人 ') + name(e.approver)}
                    </span>
                    <div className="m85-amount">
                      <strong>{dollars(e.amount)}</strong>
                      {!('method' in e) && eligible.has(e.ref) && (
                        <button type="button" onClick={() => begin('reverse', e)}>
                          <RotateCcw size={16} />
                          {translate('冲正')}
                        </button>
                      )}
                    </div>
                  </div>
                ))
            )
          ) : tab === '小费' ? (
            <Tips v={v} people={people} />
          ) : (
            shifts
              .filter((b) => tab === '班次' || b.stage !== 'active')
              .slice()
              .reverse()
              .map((b) => (
                <div key={b.id} className="m8-shift-row">
                  <b>
                    {b.account} · {title(b.stage)}
                  </b>
                  <span>{name(b.owner)}</span>
                  <span>
                    {b.opened && time(b.opened)}{' '}
                    {!hidden(b) && translate(' · 理论 ') + dollars(b.expected!)}
                  </span>
                  <button onClick={() => guide(b.id)}>
                    {b.stage === 'done' ? translate('交班报告') : translate('查看进度')}
                  </button>
                </div>
              ))
          )}
        </div>
      </>
    )
  }
  return (
    <div className="m8">
      <div className="m8-body">
        {['cash', 'reports'].includes(section) && toolbar}
        {(!task || pending) && message}
        {(!task || !!pending) && recovery}
        {content}
      </div>
      {v && (task || review) && !blind && (
        <div
          className="m8-overlay"
          style={pending || api.approvalFlow.dialog ? { display: 'none' } : undefined}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={actionTitle(task || review!.action)}
            className="m8-panel"
          >
            <div className="m8-head">
              <h2>
                {review ? translate('核对') : ''}
                {actionTitle(task || review!.action)}
              </h2>
              <button disabled={busy} aria-label={translate('关闭')} onClick={() => begin('')}>
                <X />
              </button>
            </div>
            {message}
            <div hidden={!!review}>
              {(task === 'open' || task === 'collect') && policy ? (
                <OpenDrawer
                  key={policy.revision}
                  row={task === 'open' && canOpen ? matched : undefined}
                  collect={task === 'collect'}
                  people={collectors}
                  me={
                    policy.revision ? me : (employees.find((e) => e.id === v.template?.owner)?.id ?? me)
                  }
                  name={name}
                  cancel={() => begin('')}
                  submit={(fields) =>
                    void send({
                      ...fields,
                      id: crypto.randomUUID(),
                      action: 'open',
                      revision: v.revision,
                      day: v.day!,
                      drawerRevision: policy.revision,
                    })
                  }
                />
              ) : (
                task && (
                  <Editor
                    original={original}
                    action={task}
                    v={v}
                    shift={s}
                    people={employees}
                    me={me}
                    submit={(c) => {
                      fail('')
                      check(c)
                    }}
                    cancel={() => begin('')}
                  />
                )
              )}
            </div>
            {review && (
              <>
                {review.similarTo && (
                  <p role="alert" className="m8-error">
                    {translate('30 秒内已有相同账户、类型、金额和原因的登记，请确认是否重复。')}{' '}
                  </p>
                )}
                {reviewLines(review, v, people).map((line, i) => (
                  <p className="m8-line" key={i}>
                    {line}
                  </p>
                ))}
                {approvalNeeded(review.action, review.amount ?? 0) && (
                  <p>{translate('须经理在本机批准')}</p>
                )}
                <footer>
                  <button disabled={busy} onClick={() => check(undefined)}>
                    {translate('返回修改')}{' '}
                  </button>
                  <button className="solid" disabled={busy} onClick={() => void send(review)}>
                    {review.similarTo
                      ? translate('仍要登记')
                      : translate('确认') +
                        (preferences().language === 'en' ? ' ' : '') +
                        actionTitle(task || review.action)}
                  </button>
                </footer>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function Tips({ v, people }: { v: View; people: Employee[] }) {
  return (
    v.tips?.map((t) => (
      <div key={t.id}>
        <b>{ownerName(people, t.actor)}</b>
        <span>
          {t.assigned
            ? title(t.assigned.method) + ' · ' + ownerName(people, t.assigned.owner)
            : translate('待分配')}
        </span>
        <span>{t.id}</span>
        <strong>{dollars(t.amount)}</strong>
      </div>
    )) ?? null
  )
}
function Reports({
  v,
  report,
  people,
  time,
}: {
  v: View
  report: string
  people: Employee[]
  time: (s: string) => string
}) {
  const name = (id: string) => ownerName(people, id)
  const dishes = v.dishes ?? []
  const payments = v.payments ?? []
  const sum = (items: { amount: number }[]) => dollars(items.reduce((n, p) => n + p.amount, 0))
  return (
    <div className="m8-list" data-empty={translate('暂无记录')}>
      {report === '销售明细' && (
        <>
          <h3>
            {translate('税前销售')} {dollars(v.sales)} {translate('· 堂食')} {v.guests}{' '}
            {translate('人')}{' '}
          </h3>
          {dishes.map((d, i) => (
            <div key={i}>
              <b>
                {d.code} · {title(d.source)}
              </b>
              <span>
                {name(d.server)} {translate('· 优惠')} {dollars(d.discount)}
              </span>
              <span>{d.orderId}</span>
              <strong>{dollars(d.net)}</strong>
            </div>
          ))}
        </>
      )}
      {report === '支付明细' && (
        <>
          <h3>
            {translate('净收')} {dollars(v.net)} {translate('· 平台代收单列')}
          </h3>
          {payments.map((p) => (
            <details key={p.id}>
              <summary>
                {time(p.at)} · {name(p.actor)} · {title(p.method)}
                {title(p.kind)} · {dollars(p.amount)}
              </summary>
              <p>
                {translate('流水')} {p.id} {translate('· 终端')} {p.terminal} {p.device}
              </p>
              <p>
                {translate('订单')} {p.orders.join(' / ')} {translate('· 账单')}{' '}
                {p.shares.map((s) => s.billId).join(' / ')}
              </p>
              <p>
                {translate('班次')}{' '}
                {v.balances.find((b) => b.id === p.shift)?.account ?? translate('无')}
              </p>
            </details>
          ))}
          {v.external?.map((e) => (
            <p key={e.paymentId}>
              {translate('平台代收')} {e.paymentId} · {dollars(e.external)}
            </p>
          ))}
          {v.delivery?.map((d) => (
            <p key={d.id}>
              {translate('配送费')} {time(d.at)} · {name(d.actor)} · {dollars(d.amount)} · {d.id}
            </p>
          ))}
        </>
      )}
      {report === '员工业绩' &&
        Array.from(new Set([...payments.map((p) => p.actor), ...dishes.map((d) => d.server)])).map(
          (id) => (
            <div key={id}>
              <b>{name(id)}</b>
              <span>
                {translate('服务销售')}{' '}
                {dollars(dishes.filter((d) => d.server === id).reduce((n, d) => n + d.net, 0))}
              </span>
              <span>
                {translate('经手净收')} {sum(payments.filter((p) => p.actor === id))}
              </span>
              <span>
                {translate('经手小费')} {sum((v.tips ?? []).filter((t) => t.actor === id))}
              </span>
            </div>
          ),
        )}
      {report === '小费报表' && (
        <>
          <h3>
            {translate('净小费')} {sum(v.tips ?? [])}
          </h3>
          <Tips v={v} people={people} />
        </>
      )}
      {report === '费用与成本' && (
        <>
          <h3>
            {translate('支出')} {dollars(v.expenses)} {translate('· 估算成本')}{' '}
            {v.cost == null ? translate('未设置') : dollars(v.cost)} {translate('· 已覆盖')} {v.covered}{' '}
            {translate('· 缺失')} {v.missing}
          </h3>
          {v.entries
            ?.filter((e) => /expense|packaging/.test(e.kind))
            .map((e, i) => (
              <div key={i}>
                <b>
                  {title(e.kind)} {e.category && title(e.category)}
                </b>
                <span>{name(e.actor)}</span>
                <span>
                  {e.reason} · {e.attachment}
                </span>
                <strong>{dollars(-e.amount)}</strong>
              </div>
            ))}
          {dishes.map((d, i) => (
            <div key={i}>
              <b>{d.code}</b>
              <span>{d.category}</span>
              <span>
                {translate('销售')} {dollars(d.net)}
              </span>
              <strong>{d.cost == null ? translate('未覆盖') : dollars(d.cost)}</strong>
            </div>
          ))}
        </>
      )}
      {report === '班次报告' &&
        v.balances.map((s) => (
          <details key={s.id}>
            <summary>
              {s.account} · {title(s.stage)} · {name(s.owner)} · {s.opened && time(s.opened)}
            </summary>
            <p>
              {title(s.mode)} · {s.terminal} · {s.closed && time(s.closed)}
            </p>
            {(!s.blind || !!s.counts.length) && (
              <p>
                {translate('理论')} {dollars(s.expected!)} {translate('· 实点')}{' '}
                {s.counts.map((c) => dollars(c.amount)).join(' / ')}{' '}
                {translate('·\n                差异')}{' '}
                {s.difference == null ? translate('待清点') : dollars(s.difference)}
              </p>
            )}
            {s.review && (
              <p>
                {translate('差异说明')} {s.review.reason} · {name(s.review.owner)} · {s.review.deadline}
              </p>
            )}
            <p>
              {translate('签字')} {ownerName(people, s.signed)} {translate('· 接班')}{' '}
              {ownerName(people, s.accepted)}
            </p>
          </details>
        ))}
    </div>
  )
}
