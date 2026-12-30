import type { OrderId, PortionId } from '@dinehalo/domain-primitives'

export type KitchenDisplayItem = {
  orderId: OrderId
  portionId: PortionId
  componentId: string
  station: string
  productId: string
  spec: string
  options: readonly string[]
  preferences: readonly string[]
  note: string
  firedAtMs: number | null
  progress: 'pending' | 'started' | 'completed' | 'unknown'
}

// Inputs are the currently effective components. Each group keeps its original
// members so selection and changes always address a specific portion/component.
export function groupKitchenItems<T extends KitchenDisplayItem>(
  items: readonly T[],
  view: { station?: string; acrossOrders?: boolean } = {},
): T[][] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    if (view.station !== undefined && view.station !== item.station) continue
    const key = JSON.stringify([
      view.acrossOrders ? null : item.orderId,
      item.station,
      item.productId,
      item.componentId,
      item.spec,
      item.options.toSorted(),
      item.preferences.toSorted(),
      item.note,
    ])
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return [...groups.values()]
}

export function kitchenAlert(
  item: Pick<KitchenDisplayItem, 'firedAtMs' | 'progress'>,
  nowMs: number,
  limits = { warningMinutes: 10, overdueMinutes: 15 },
): 'none' | 'warning' | 'overdue' {
  if (item.firedAtMs === null || item.progress === 'completed') return 'none'
  const elapsed = nowMs - item.firedAtMs
  if (elapsed >= limits.overdueMinutes * 60_000) return 'overdue'
  return elapsed >= limits.warningMinutes * 60_000 ? 'warning' : 'none'
}
