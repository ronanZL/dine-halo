import type { EmployeeRole, State } from '@dinehalo/contracts'

// Operational staff need today's orders and pending cash references for safe clearing.
// Only cashiers also need paid, uncollected pickup orders carried from earlier days.
export function filterState(state: State, role: Exclude<EmployeeRole, 'kitchen' | 'expo'>): State {
  if (role === 'manager' || role === 'owner') return state
  const current = state.days.find((day) => !day.closed)?.id
  const cashier = role === 'cashier'
  const orders = state.orders.filter((order) => {
    if (order.dayId === current) return cashier || !order.mode
    return (
      cashier && order.status === 'paid' && !!order.collection?.queued && !order.collection.collected
    )
  })
  const days = new Set(orders.map((order) => order.dayId))
  const ids = new Set<string>(orders.map((order) => order.id))
  const tasks = state.tasks.filter((task) => ids.has(task.orderId))
  const visibleTasks = new Set(tasks.map((task) => task.id))
  const portions = new Set<string>(orders.flatMap((order) => order.portions.map((p) => p.id)))
  const { catalog } = state
  const result: State = {
    ...state,
    orders,
    days: state.days
      .filter((day) => day.id === current || days.has(day.id))
      .map((day) => ({ ...day, report: null })),
    audit: [],
    catalog: {
      ...catalog,
      draft: null,
      history: catalog.history.slice(-1).map((menu) => ({ ...menu, products: [] })),
      overrides: [],
      swaps: catalog.swaps
        .filter((swap) => ids.has(swap.order_id))
        .map((swap) => ({ ...swap, feedback: '' })),
    },
    tasks,
    kitchenProgress: (state.kitchenProgress ?? []).filter((order) => ids.has(order.orderId)),
    tickets: state.tickets
      .filter((ticket) => visibleTasks.has(ticket.taskId))
      .map((ticket) => ({ ...ticket, reason: '', approvedBy: null, restock: null })),
    settlements: (state.settlements ?? []).filter((s) => s.dayId === current),
    splits: (state.splits ?? []).filter((plan) => plan.orderIds.every((id) => ids.has(id))),
    paidNotes: cashier ? (state.paidNotes ?? []).filter((note) => portions.has(note.portionId)) : [],
  }
  if (!cashier) delete result.m7
  delete result.settings
  if (!cashier && result.capabilities)
    result.capabilities = { quickOrders: false, pickup: false, contacts: false }
  return result
}
