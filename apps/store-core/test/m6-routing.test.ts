import { expect, test } from 'vitest'
import {
  routeKitchenBatch,
  type KitchenRouteRule,
  type KitchenStation,
} from '../src/modules/kitchen/routing.ts'

const stations = new Map<string, KitchenStation>([
  ['wok', { mode: 'both', printers: ['P1', 'P1'] }],
  ['soup', { mode: 'paper', printers: ['P2'] }],
  ['drinks', { mode: 'display', printers: [] }],
])
const rules: KitchenRouteRule[] = [
  { id: 'category', category: 'lunch', service: 'toGo', station: 'drinks' },
  { id: 'product', productId: 'C12', station: 'wok' },
  { id: 'defaultSoup', productId: 'C12', componentId: 'soup', station: 'wok' },
  { id: 'takeoutSoup', productId: 'C12', componentId: 'soup', service: 'toGo', station: 'soup' },
]
const dish = {
  productId: 'C12',
  portionId: 'a',
  categories: ['lunch'],
  componentId: 'main',
  modifiers: ['免葱'],
}
const soup = { ...dish, componentId: 'soup', modifiers: [] }

test('B01: rank component before product before category, then service, retaining parent instructions', () => {
  const tea = { ...dish, productId: 'T01', portionId: 'b', modifiers: [] }
  const result = routeKitchenBatch('toGo', [dish, soup, tea], [...rules].reverse(), stations)
  expect(result).toEqual({
    ok: true,
    routes: [
      { item: dish, ruleIds: ['product'], station: 'wok', display: true, printers: ['P1'] },
      { item: soup, ruleIds: ['takeoutSoup'], station: 'soup', display: false, printers: ['P2'] },
      { item: tea, ruleIds: ['category'], station: 'drinks', display: true, printers: [] },
    ],
  })
})

test('B01: overlapping rules for one station do not duplicate production or suppress distinct portions', () => {
  const other = { ...dish, portionId: 'b' }
  const result = routeKitchenBatch(
    'table',
    [dish, other],
    [...rules, { id: 'duplicate', productId: 'C12', station: 'wok' }],
    stations,
  )
  expect(result).toMatchObject({
    ok: true,
    routes: [
      { item: dish, ruleIds: ['product', 'duplicate'], printers: ['P1'] },
      { item: other, printers: ['P1'] },
    ],
  })
})

test('B02: reject the whole batch and identify every conflicting or missing component', () => {
  const tea = { ...dish, productId: 'T01', portionId: 'b', categories: ['tea', 'cold'] }
  const missing = { ...dish, productId: 'D12', portionId: 'c' }
  const result = routeKitchenBatch(
    'table',
    [dish, soup, tea, missing],
    [
      ...rules,
      { id: 'cold', category: 'cold', station: 'wok' },
      { id: 'tea', category: 'tea', station: 'drinks' },
      { id: 'broken', productId: 'C12', componentId: 'soup', station: 'other', service: 'table' },
    ],
    stations,
  )
  expect(result).toEqual({
    ok: false,
    issues: [
      { item: soup, reason: 'missing', ruleIds: ['broken'] },
      { item: tea, reason: 'conflict', ruleIds: ['cold', 'tea'] },
      { item: missing, reason: 'missing', ruleIds: [] },
    ],
  })
})

test('B02: a dual station needs a printer even if the display works', () => {
  const broken = new Map(stations)
  broken.set('wok', { mode: 'both', printers: [] })
  expect(routeKitchenBatch('eatIn', [dish], rules, broken)).toMatchObject({
    ok: false,
    issues: [{ reason: 'missing' }],
  })
})
