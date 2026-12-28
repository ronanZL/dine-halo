import { useSyncExternalStore } from 'react'
import { localMinute } from '@dinehalo/domain-primitives'
type Preferences = {
  language: 'zh' | 'tw' | 'en'
  dish: 'both' | 'zh' | 'en'
  clock: '12' | '24'
  date: 'ymd' | 'mdy' | 'dmy'
}
const key = 'dinehalo.preferences'
const initial: Preferences = { language: 'zh', dish: 'both', clock: '24', date: 'ymd' }
function load(): Preferences {
  try {
    return {
      ...initial,
      ...JSON.parse(sessionStorage.getItem(key) ?? localStorage.getItem(key) ?? '{}'),
    }
  } catch {
    return initial
  }
}
let current = load()
export const preferences = () => current
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const usePreferences = () => useSyncExternalStore(subscribe, preferences)
function persist() {
  sessionStorage.setItem(key, JSON.stringify(current))
  document.documentElement.lang = { zh: 'zh-Hans', tw: 'zh-Hant', en: 'en' }[current.language]
}
persist()
export function changePref(p: Partial<Preferences>) {
  current = { ...current, ...p }
  persist()
  localStorage.setItem(key, JSON.stringify(current))
  for (const listener of listeners) listener()
}
export function dateText(day: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return day
  const [y, m, d] = day.split('-')
  const f = current.date
  return f === 'dmy' ? [d, m, y].join('/') : f === 'mdy' ? [m, d, y].join('/') : day
}
export function clockText(iso: string, zone: string, seconds = true) {
  return new Date(iso).toLocaleTimeString('en-US', {
    timeZone: zone,
    hourCycle: current.clock === '12' ? 'h12' : 'h23',
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
  })
}
export function stamp(iso: string, zone: string) {
  return dateText(localMinute(new Date(iso), zone).slice(0, 10)) + ' ' + clockText(iso, zone, false)
}
type Name = { zh: string; en: string }
export function primaryName(n: Name) {
  return current.dish === 'en' ? n.en || n.zh : n.zh || n.en
}
export function secondaryName(n: Name) {
  return current.dish === 'both' ? n.en : ''
}
export function dishName(n: Name) {
  return [primaryName(n), secondaryName(n)].filter(Boolean).join(' / ')
}
