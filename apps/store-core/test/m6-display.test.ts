import type { OrderId, PortionId } from '@dinehalo/domain-primitives'
import { expect, test } from 'vitest'
import {
  groupKitchenItems,
  kitchenAlert,
  type KitchenDisplayItem,
} from '../src/modules/kitchen/display.ts'

function item(n: number, changes: Partial<KitchenDisplayItem> = {}): KitchenDisplayItem {
  return {
    orderId: 'A' as OrderId,
    portionId: String(n) as PortionId,
    componentId: 'main',
    station: '炒锅',
    productId: '左宗鸡',
    spec: '标准',
    options: ['b', 'a'],
    preferences: [],
    note: '',
    firedAtMs: 1000,
    progress: 'pending',
    ...changes,
  }
}

test('K01 default separates orders, summary keeps individual items and progress', () => {
  const a = item(1)
  const b = item(2, { orderId: 'B' as OrderId, options: ['a', 'b'], progress: 'started' })
  const c = item(3, { preferences: ['免葱'] })
  const d = item(4, { preferences: ['加辣'] })
  const items = [a, b, c, d]
  expect(groupKitchenItems(items)).toEqual([[a], [b], [c], [d]])
  expect(groupKitchenItems(items, { acrossOrders: true })).toEqual([[a, b], [c], [d]])
  expect(a.options).toEqual(['b', 'a'])
})

test('K01 separate stations, products, sizes, notes and repeated options', () => {
  const items = [
    item(1),
    item(2, { station: '备餐' }),
    item(3, { productId: '芝麻鸡' }),
    item(4, { spec: '小份' }),
    item(5, { note: '另装' }),
    item(6, { options: ['a', 'b', 'b'] }),
    item(7, { componentId: 'soup' }),
  ]
  expect(groupKitchenItems(items, { station: '炒锅' })).toEqual(
    items.filter((i) => i.station === '炒锅').map((i) => [i]),
  )
})

test('K02 held items have no alert, completion clears it and recall keeps the fire time', () => {
  const dish = item(1)
  expect(kitchenAlert({ ...dish, firedAtMs: null }, 999999)).toBe('none')
  expect(kitchenAlert(dish, 600999)).toBe('none')
  expect(kitchenAlert(dish, 601000)).toBe('warning')
  expect(kitchenAlert(dish, 900999)).toBe('warning')
  expect(kitchenAlert({ ...dish, progress: 'completed' }, 901000)).toBe('none')
  expect(kitchenAlert({ ...dish, progress: 'started' }, 901000)).toBe('overdue')
})

test('K02 station thresholds apply independently', () => {
  const limits = { warningMinutes: 2, overdueMinutes: 3 }
  expect(kitchenAlert(item(1), 121000, limits)).toBe('warning')
  expect(kitchenAlert(item(1), 181000, limits)).toBe('overdue')
  expect(kitchenAlert(item(2), 181000)).toBe('none')
})
