import { localMinute } from '@dinehalo/domain-primitives'
import { windowMatches, validHours } from './menu.ts'
export type Settings = {
  zh: string
  en: string
  address: string
  city: string
  region: string
  postal: string
  phone: string
  logo: string
  zone: string
  cutoff: number
  hours: string
  webHours: string
  lunchHours: string
  special: { date: string; hours: string }[]
  defaultRate: number | null
  groups: { id: string; name: string; rate: number }[]
  rules: { productId?: string; code: string; group: string; rate: number }[]
}
export function settingsIssue(s: Settings) {
  if (!s.zh.trim() || !s.en.trim()) return '请填写中英文店名'
  if (
    s.logo &&
    !/^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[A-Za-z0-9+/]*={0,2}$/.test(s.logo)
  )
    return '请使用 PNG 或 JPEG 图片'
  if (s.phone && (s.phone.replace(/\D/g, '').length < 7 || !/^\+?[\d(). -]{7,25}$/.test(s.phone)))
    return '请核对门店电话'
  try {
    new Intl.DateTimeFormat('en', { timeZone: s.zone })
  } catch {
    return '无效时区'
  }
  if (!Number.isInteger(s.cutoff) || s.cutoff < 0 || s.cutoff > 23) return '切点须为 0 至 23 的整数'
  if (![s.hours, s.webHours, s.lunchHours].every(validHours)) return '时段格式错误'
  const dates = new Set<string>()
  for (const { date, hours } of s.special) {
    const d = new Date(date + 'T00:00:00Z')
    if (
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(+d) ||
      d.toISOString().slice(0, 10) !== date ||
      dates.has(date)
    )
      return '特殊日期无效或重复'
    dates.add(date)
    if (
      hours &&
      hours
        .split(',')
        .some((w) => !validHours('* ' + w.trim()) || w.trim().slice(0, 5) >= w.trim().slice(6))
    )
      return '特殊日期仅接受当日时段'
  }
  const valid = (n: number) => Number.isInteger(n) && n >= 0 && n <= 100000
  if (s.defaultRate !== null && !valid(s.defaultRate)) return '税率须为 0 至 100%，最多三位小数'
  const ids = new Set(['fixed', 'exempt', 'menu'])
  const names = new Set<string>()
  for (const g of s.groups) {
    if (!g.name.trim() || ids.has(g.id) || names.has(g.name.trim()) || !valid(g.rate))
      return '请核对分组名称及税率'
    names.add(g.name.trim())
    ids.add(g.id)
  }
  if (
    new Set(s.rules.map((r) => r.productId ?? r.code)).size !== s.rules.length ||
    s.rules.some((r) => r.productId === '' || !ids.has(r.group) || !valid(r.rate))
  )
    return '请重新分配商品税率'
  return ''
}
export function effectiveTax(s: Settings, code: string, menuBps: number, productId = 'pine-' + code) {
  const r = s.rules.find((r) =>
    r.productId === undefined ? r.code === code : r.productId === productId,
  )
  if (!r) return s.defaultRate === null ? menuBps : s.defaultRate / 10
  if (r.group === 'menu') return menuBps
  if (r.group === 'exempt') return 0
  return (r.group === 'fixed' ? r.rate : s.groups.find((g) => g.id === r.group)!.rate) / 10
}
export function inService(s: Settings, zone: string, at: string, web = false) {
  const date = localMinute(new Date(at), zone).slice(0, 10)
  const today = s.special.find((v) => v.date === date)
  if (today)
    return (
      !!today.hours &&
      windowMatches(
        today.hours
          .split(',')
          .map((w) => '* ' + w.trim())
          .join(','),
        at,
        zone,
      )
    )
  const yesterday = new Date(Date.parse(date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10)
  const windows = web ? s.webHours : s.hours
  if (!s.special.some((v) => v.date === yesterday)) return windowMatches(windows, at, zone)
  // Yesterday's special hours also replace its normal overnight carry.
  return windowMatches(
    windows
      .split(',')
      .map((w) => {
        const [day, range] = w.trim().split(' ')
        const [a, b] = range!.split('-')
        return a! > b! ? day + ' ' + a + '-24:00' : w
      })
      .join(','),
    at,
    zone,
  )
}
export function taxCents(net: number, bps: number) {
  const rate = bps * 10
  if (!Number.isSafeInteger(rate) || rate < 0 || rate > 100000) throw new RangeError('Invalid tax rate')
  return Number((BigInt(net) * BigInt(rate) + 50000n) / 100000n)
}
