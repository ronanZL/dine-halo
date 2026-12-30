import type { QuickMode } from '@dinehalo/contracts'

type Service = QuickMode | 'table' | 'pickup'

export type KitchenRouteRule = {
  id: string
  service?: Service
  station: string
} & ({ category: string } | { productId: string; componentId?: string })

export type KitchenStation = {
  mode: 'paper' | 'display' | 'both'
  printers: readonly string[]
}

// One item per independently prepared component. Instructions stay on their parent.
export type KitchenRouteItem = {
  portionId: string
  productId: string
  categories: readonly string[]
  componentId: string
  modifiers: readonly string[]
}

type Match<T> = { item: T; ruleIds: string[] }
type Route<T> = Match<T> & { station: string; display: boolean; printers: string[] }
type Issue<T> = Match<T> & { reason: 'missing' | 'conflict' }

function priority(rule: KitchenRouteRule, item: KitchenRouteItem, service: Service) {
  if (rule.service !== undefined && rule.service !== service) return 0
  const specific = rule.service === service ? 1 : 0
  if ('category' in rule) return item.categories.includes(rule.category) ? 1 + specific : 0
  if (rule.productId !== item.productId) return 0
  if (rule.componentId === undefined) return 3 + specific
  return rule.componentId === item.componentId ? 5 + specific : 0
}

function winningRules(rules: readonly KitchenRouteRule[], item: KitchenRouteItem, service: Service) {
  let best = 0
  const winners: KitchenRouteRule[] = []
  for (const rule of rules) {
    const score = priority(rule, item, service)
    if (score === 0 || score < best) continue
    if (score > best) winners.length = 0
    best = score
    winners.push(rule)
  }
  return winners
}

export function routeKitchenBatch<T extends KitchenRouteItem>(
  service: Service,
  items: readonly T[],
  rules: readonly KitchenRouteRule[],
  stations: ReadonlyMap<string, KitchenStation>,
): { ok: true; routes: Route<T>[] } | { ok: false; issues: Issue<T>[] } {
  const routes: Route<T>[] = []
  const issues: Issue<T>[] = []
  for (const item of items) {
    const winners = winningRules(rules, item, service)
    const ruleIds = winners.map((rule) => rule.id)
    const station = winners[0]?.station
    if (winners.some((rule) => rule.station !== station)) {
      issues.push({ item, ruleIds, reason: 'conflict' })
      continue
    }
    const target = station && stations.get(station)
    if (!station || !target || (target.mode !== 'display' && !target.printers.length)) {
      issues.push({ item, ruleIds, reason: 'missing' })
      continue
    }
    routes.push({
      item,
      ruleIds,
      station,
      display: target.mode !== 'paper',
      printers: target.mode === 'display' ? [] : [...new Set(target.printers)],
    })
  }
  return issues.length ? { ok: false, issues } : { ok: true, routes }
}
