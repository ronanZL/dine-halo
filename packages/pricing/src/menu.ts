import type { Offer, Option } from './index.ts'
export type Modifier = {
  name: string
  min: number
  max: number
  minKinds: number
  maxKinds: number
  perItem: number
  defaults: string[]
  options: { id: string; zh: string; en: string; extra: number }[]
}
export type Product = {
  units?: number
  id: string
  alias?: string
  station?: string
  archived?: boolean
  storeOff?: boolean
  webOff?: boolean
  modifiers?: Modifier[]
  code: string
  zh: string
  en: string
  spec: string
  base: number
  pool: string
  categories: string[]
  tax: number
  template: 'single' | 'lunch' | 'pair'
  lunchOnly: boolean
  web?: number
  lunch?: number
  cross?: number
  fried?: number
  distinct?: boolean
  hidden?: string[]
  soups?: string[]
}
export type Menu = {
  zone: string
  cutoff: number
  hours: string
  webHours: string
  lunchHours: string
  fried: number
  products: Product[]
}
export type Override = {
  target: string
  channel: string
  until: string
  amount: number | null
  reason: string
}
export function demoMenu(): Menu {
  const products: Product[] = []
  function item(
    code: string,
    zh: string,
    en: string,
    base: number,
    pool = code,
    template: Product['template'] = 'single',
  ) {
    products.push({
      id: 'pine-' + code,
      code,
      zh,
      en,
      base,
      pool,
      template,
      spec: '标准份',
      categories: template === 'lunch' ? ['午餐'] : ['常用'],
      tax: 0,
      lunchOnly: template === 'lunch',
    })
  }
  item('C12', '左宗鸡午餐套餐', "General Tso's Chicken Lunch", 1295, 'general-tso', 'lunch')
  products[0]!.categories.push('热门')
  item('D12', '左宗鸡单点', "General Tso's Chicken", 1495, 'general-tso')
  item('F2', '双人套餐', 'Dinner for Two', 3200, 'pair', 'pair')
  item('D18', '宫保鸡丁', 'Kung Pao Chicken', 1595)
  item('T01', '茉莉花茶', 'Jasmine Tea', 250)
  item('A01', '素春卷', 'Vegetable Spring Rolls', 495)
  item('A02', '鲜虾烧卖', 'Shrimp Shumai', 695)
  item('N02', '牛肉炒面', 'Beef Chow Mein', 1395)
  item('C15', '西兰花牛肉午餐', 'Beef and Broccoli Lunch', 1395, 'beef', 'lunch')
  products.at(-1)!.fried = 0
  return {
    zone: 'America/New_York',
    cutoff: 4,
    hours: '* 00:00-24:00',
    webHours: '* 00:00-24:00',
    lunchHours: '* 11:00-15:00',
    fried: 150,
    products,
  }
}
const interval = /^([0-6*]) ((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d|24:00)$/
import { effectiveTax, inService, type Settings } from './settings.ts'
export function validHours(hours: string) {
  return hours.split(',').every((w) => {
    const v = interval.exec(w.trim())
    return !!v && v[2] !== v[3]
  })
}
export function windowMatches(windows: string, at: string, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(at))
  const field = (key: string) => parts.find((p) => p.type === key)!.value
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(field('weekday'))
  const time = field('hour') + ':' + field('minute')
  return windows.split(',').some((w) => {
    const m = interval.exec(w.trim())
    if (!m) return false
    const d = m[1]!,
      start = m[2]!,
      end = m[3]!
    const matches = (n: number) => d === '*' || +d === n
    return start < end
      ? matches(day) && start <= time && time < end
      : (matches(day) && start <= time) || (matches((day + 6) % 7) && time < end)
  })
}
const soups = [
  ['egg', '蛋花汤', 'Egg Drop'],
  ['hot', '酸辣汤', 'Hot & Sour'],
  ['wonton', '云吞汤', 'Wonton'],
] as const
function feasibleGroup(g: Modifier, ids: string[], defaults: string[]) {
  const kinds = new Set(defaults)
  const possible = Math.min(ids.length, g.maxKinds)
  return (
    defaults.every((id) => ids.includes(id) && defaults.filter((v) => v === id).length <= g.perItem) &&
    kinds.size <= possible &&
    possible >= g.minKinds &&
    Math.max(g.min, defaults.length + Math.max(0, g.minKinds - kinds.size)) <=
      Math.min(g.max, possible * g.perItem)
  )
}
// Position overrides can make a group impossible even when every slot has options.
function feasibleSlots(g: Modifier, slots: Offer['groups'], withDefaults: boolean) {
  const ids = g.options.map((v) => v.id)
  const choices = slots
    .map((slot) =>
      slot.options
        .filter((o) => !o.blocked && (!withDefaults || !slot.defaultId || slot.defaultId === o.id))
        .map((o) => (o.ref ? ids.indexOf(o.ref) : -1)),
    )
    .sort((a, b) => a.length - b.length)
  const counts = ids.map(() => 0)
  const seen = new Set<string>()
  function visit(i: number, kinds: number, total: number): boolean {
    const left = choices.length - i
    if (kinds > g.maxKinds || kinds + left < g.minKinds || total + left < g.min) return false
    if (!left) return true
    const key = i + ':' + counts.join(',')
    if (seen.has(key)) return false
    seen.add(key)
    for (const option of choices[i]!) {
      if (option < 0) {
        if (visit(i + 1, kinds, total)) return true
        continue
      }
      const n = counts[option]!
      if (n >= g.perItem) continue
      counts[option] = n + 1
      if (visit(i + 1, kinds + Number(!n), total + 1)) return true
      counts[option] = n
    }
    return false
  }
  return visit(0, 0, 0)
}
export type MenuIssue = { index: number | null; field: string; message: string }
export function productLabel(p: Product, index: number) {
  return (
    '第 ' +
    (index + 1) +
    ' 款 · ' +
    [p.code, p.zh.trim() || p.en.trim() || '未命名商品'].filter(Boolean).join(' ')
  )
}
export function validateMenu(m: Menu) {
  return menuIssues(m).map(
    (e) =>
      (e.index === null ? '门店设置' : productLabel(m.products[e.index]!, e.index)) + ' · ' + e.message,
  )
}
export function menuIssues(m: Menu) {
  const errors: MenuIssue[] = []
  const store = (field: string, message: string) =>
    errors.push({ index: null, field: 'store-' + field, message })
  try {
    new Intl.DateTimeFormat('en', { timeZone: m.zone })
  } catch {
    store('zone', '请填写有效的门店时区')
  }
  const valid = (n: number) => Number.isInteger(n) && n >= 0 && n <= 9999999
  if (!valid(m.fried)) store('fried', '共享炒饭加价须为非负整数美分')
  if (!valid(m.cutoff) || m.cutoff > 23) store('cutoff', '营业日切点须为 0 至 23 的整数')
  for (const [key, label] of [
    ['hours', '堂食营业'],
    ['webHours', '网页营业'],
    ['lunchHours', '午市窗口'],
  ] as const) {
    if (
      m[key].split(',').some((w) => {
        const v = interval.exec(w.trim())
        return !v || v[2] === v[3]
      })
    )
      store(key, label + '时段无效，请按 * 11:00-15:00 的格式填写')
  }
  const codes = new Map<string, number>()
  const keys = new Set<string>()
  if (!m.products.length) store('products', '菜单为空，请添加商品')
  for (const [index, p] of m.products.entries()) {
    const bad = (field: string, message: string) => errors.push({ index, field, message })
    const code = p.code.toUpperCase()
    const previous = codes.get(code)
    if (!p.code.trim()) bad('code', '请填写菜号')
    else if (!/^[A-Za-z0-9_-]{1,64}$/.test(p.code))
      bad('code', '菜号只可用英文字母、数字、下划线或短横线')
    else if (previous !== undefined) bad('code', '菜号与第 ' + (previous + 1) + ' 款重复，请更换菜号')
    else codes.set(code, index)
    if (
      p.units !== undefined &&
      (!valid(p.units) || p.units < 1 || p.units > 20 || (p.template === 'pair' && p.units !== 1))
    )
      bad('units', '每份扣减量须为 1 至 20 的整数')
    if (!p.id || keys.has(p.id)) bad('code', '商品标识重复，请重新创建商品')
    keys.add(p.id)
    const mods = p.modifiers ?? []
    if ((p.template === 'pair' && mods.length) || mods.reduce((n, g) => n + g.max, 0) > 10)
      bad('modifiers', '双人模板不支持附加组，其他模板最多 10 个选择位置')
    for (const [i, g] of mods.entries()) {
      const group = 'group-' + i
      const name = '第 ' + (i + 1) + ' 组 ' + g.name
      if (!g.name.trim()) bad(group, '请填写第 ' + (i + 1) + ' 组的组名')
      for (const [j, o] of g.options.entries()) {
        for (const k of ['zh', 'en', 'extra'] as const) {
          if (k === 'extra' ? !valid(o.extra) : !o[k].trim())
            bad(
              group + '-' + j + '-' + k,
              name + ' · 选项 ' + (j + 1) + ' 请检查' + { zh: '中文名', en: '英文名', extra: '加价' }[k],
            )
        }
      }
      const ids = new Set(g.options.map((o) => o.id))
      if (
        g.options.some((o) => !/^[-A-Za-z0-9_]{1,32}$/.test(o.id)) ||
        ids.size !== g.options.length ||
        ids.has('none') ||
        !ids.size
      )
        bad(group, name + ' · 请添加有效且不重复的选项')
      if (
        ![g.min, g.max, g.minKinds, g.maxKinds, g.perItem].every((n) => valid(n) && n <= 10) ||
        g.max < 1 ||
        g.min > g.max ||
        g.minKinds > g.maxKinds ||
        g.maxKinds > g.max ||
        g.perItem < 1 ||
        !feasibleGroup(
          g,
          g.options.map((o) => o.id),
          g.defaults,
        )
      )
        bad(group + '-max', name + ' · 请核对数量、默认项和必选组合')
      if (
        !p.webOff &&
        !feasibleGroup(
          g,
          g.options.filter((o) => !p.hidden?.includes(o.id)).map((o) => o.id),
          [],
        )
      )
        bad(group, name + ' · 网页无可选组合')
    }

    for (const [key, label] of [
      ['zh', '中文名'],
      ['en', '英文名'],
      ['spec', '规格'],
    ] as const)
      if (!p[key].trim()) bad(key, '请填写' + label)
    if (!p.categories.length || p.categories.some((c) => !c.trim()))
      bad('categories', '请填写分类并移除多余的逗号')
    if (!/^[-A-Za-z0-9_]{1,64}$/.test(p.pool))
      bad('pool', '请填写出品池，仅限字母、数字、短横线和下划线')
    if (!valid(p.tax) || p.tax > 10000) bad('tax', '税率须为 0 至 10000 的整数基点')
    for (const [key, label] of [
      ['base', '基础价'],
      ['lunch', '午市价'],
      ['web', '网页价'],
      ['cross', '网页午市价'],
      ['fried', '换饭例外'],
    ] as const) {
      const n = p[key]
      if (n === undefined && key !== 'base') continue
      if (n === undefined || !valid(n) || (key !== 'fried' && n === 0))
        bad(key, label + '须为' + (key === 'fried' ? '非负' : '正') + '整数美分，上限 9999999')
    }
    if (p.lunch !== undefined && p.web !== undefined && p.lunch !== p.web && p.cross === undefined)
      bad('cross', '午市价与网页价冲突，请填写网页午市价')
    if (p.template === 'lunch') {
      const ids = p.soups ?? soups.map((s) => s[0])
      if (
        !ids.length ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !soups.some((s) => s[0] === id))
      )
        bad('template', '必选汤无效，请核对套餐模板')
      if (ids.every((id) => p.hidden?.includes(id))) bad('hidden', '网页无可选汤，请至少保留一种')
    }
  }
  return errors
}
export function compile(
  m: Menu,
  at: string,
  channel: 'web' | 'store',
  overrides: Override[],
  revision = 2,
  remaining: Record<string, number> = {},
  settings?: Settings,
): Offer[] {
  const lunch = windowMatches(settings?.lunchHours ?? m.lunchHours, at, m.zone)
  const web = channel === 'web'
  const open = settings
    ? inService(settings, m.zone, at, web)
    : windowMatches(web ? m.webHours : m.hours, at, m.zone)
  const active = overrides.filter(
    (o) => (o.channel === 'all' || o.channel === channel) && (!o.until || o.until > at),
  )
  const stopped = (target: string) => active.some((o) => o.amount === null && o.target === target)
  const override = (target: string) => active.find((o) => o.amount !== null && o.target === target)
  const out = (pool: string) => stopped('pool:' + pool) || remaining[pool] === 0
  return m.products.map((p) => {
    const family = p.template === 'pair'
    const temp = override(p.code)
    const [source, base] = temp
      ? ['临时', temp.amount!]
      : web && lunch && p.cross !== undefined
        ? ['网页午市', p.cross]
        : web && p.web !== undefined
          ? ['网页', p.web]
          : lunch && p.lunch !== undefined
            ? ['午市', p.lunch]
            : ['基础', p.base]
    const groups: Offer['groups'] = []
    function option(id: string, zh: string, en: string, extra = 0, pool?: string): Option {
      const key = p.code + ':' + id
      return {
        id,
        zh,
        en,
        extra: override(key)?.amount ?? extra,
        ...(pool ? { pool } : {}),
        blocked:
          stopped('option:' + id) ||
          stopped(key) ||
          !!(pool && out(pool)) ||
          !!(web && p.hidden?.includes(id)),
      }
    }
    if (p.template === 'lunch') {
      groups.push({
        id: 'soup',
        zh: '汤品',
        options: soups
          .filter((s) => !p.soups || p.soups.includes(s[0]))
          .map((s) => option(s[0], s[1], s[2])),
      })
      const white = option('white', '白饭', 'White Rice')
      groups.push({
        id: 'rice',
        zh: '主食',
        ...(!white.blocked ? { defaultId: 'white' } : {}),
        options: [white, option('fried', '炒饭', 'Fried Rice', p.fried ?? m.fried)],
      })
    }
    if (family)
      for (const n of [1, 2]) {
        groups.push({
          id: 'main' + n,
          zh: '主菜 ' + n,
          options: [
            option(n + '-chicken', '左宗鸡', "General Tso's", 200, 'general-tso'),
            option(n + '-beef', '西兰花牛肉', 'Beef & Broccoli', 0, 'beef'),
          ],
        })
        groups.push({
          id: 'method' + n,
          zh: '做法 ' + n,
          options: [
            option(n + '-plain', '原味', 'Regular'),
            option(n + '-onion', '免葱', 'No onion'),
            option(n + '-hot', '加辣', 'Spicy'),
          ],
        })
      }
    let unavailable = ''
    for (const [i, g] of (p.modifiers ?? []).entries()) {
      const enabled = g.options
        .filter((o) => !stopped('option:' + o.id) && !(web && p.hidden?.includes(o.id)))
        .map((o) => o.id)
      const start = groups.length
      for (let j = 0; j < g.max; j++) {
        const id = 'g' + i + 's' + j
        const options: Option[] = g.options.map((v) => {
          const o = option(id + '-' + v.id, v.zh, v.en, v.extra)
          return { ...o, ref: v.id, blocked: !!o.blocked || !enabled.includes(v.id) }
        })
        if (j >= g.min) options.push({ id: id + '-none', zh: '不选', en: 'Skip', extra: 0 })
        const preset = g.defaults[j]
        const defaultId =
          preset && options.some((o) => o.ref === preset && !o.blocked)
            ? id + '-' + preset
            : j >= g.min
              ? id + '-none'
              : undefined
        groups.push({
          id,
          zh: g.name + ' ' + (j + 1) + ' · 最多 ' + g.max + ' 份',
          options,
          ...(defaultId ? { defaultId } : {}),
        })
      }
      const slots = groups.slice(start)
      if (!feasibleSlots(g, slots, false)) unavailable = '缺少可选' + g.name
      if (!feasibleSlots(g, slots, true))
        for (const s of slots) if (!s.defaultId?.endsWith('-none')) delete s.defaultId
    }
    const missing = groups.find((g) => g.options.every((o) => o.blocked))
    const feasible =
      !family ||
      groups[0]!.options.some(
        (a) =>
          !a.blocked &&
          groups[2]!.options.some(
            (b) => !b.blocked && (a.pool !== b.pool || (!p.distinct && (remaining[a.pool!] ?? 2) >= 2)),
          ),
      )
    const blocked =
      p.archived || (web ? p.webOff : p.storeOff)
        ? '未上架'
        : unavailable
          ? unavailable
          : !open
            ? '非营业时间'
            : p.lunchOnly && !lunch
              ? '已过或未到午市'
              : stopped(p.code)
                ? '已停售'
                : !family && (out(p.pool) || (remaining[p.pool] ?? Infinity) < (p.units ?? 1))
                  ? '出品停售或售罄'
                  : missing
                    ? '缺少可选' + missing.zh
                    : !feasible
                      ? '主菜种类或份数不足'
                      : ''
    const basis = JSON.stringify([
      revision,
      channel,
      source,
      base,
      temp?.until,
      groups.flatMap((g) => g.options.map((o) => o.extra)),
    ])
    return {
      productId: p.id,
      units: p.units ?? 1,
      station: p.station ?? '热档',
      alias: p.alias ?? '',
      modifiers: p.modifiers ?? [],
      code: p.code,
      zh: p.zh,
      en: p.en,
      base,
      source,
      basis,
      revision,
      groups,
      tax: settings ? effectiveTax(settings, p.code, p.tax, p.id) : p.tax,
      categories: p.categories,
      family,
      distinct: !!p.distinct,
      pool: p.pool,
      blocked,
      lunchOnly: p.lunchOnly,
      lunchOpen: lunch,
      lunchHours: settings?.lunchHours ?? m.lunchHours,
      zone: m.zone,
      spec: p.spec,
    }
  })
}
