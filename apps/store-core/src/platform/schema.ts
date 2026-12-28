import type { Generated, Kysely, Transaction } from 'kysely'
import type {
  BusinessDate,
  BusinessDayId,
  TableId,
  OrderId,
  OrderItemId,
  PortionId,
  CheckId,
  PaymentId,
  TaskId,
  StoreId,
  DiningSessionId,
  Version,
} from '@dinehalo/domain-primitives'
import type { Collection, Action, QuickMode, PortionView } from '@dinehalo/contracts'
export interface Schema {
  day_context: { day_id: BusinessDayId; zone: string; cutoff: number; estimated: number }
  setting_logos: { id: Generated<number>; image: string }
  settings: {
    approvedBy: string
    version: number
    body: string
    actor: string
    at: string
    terminal: string
    reason: string
  }
  stores: { id: StoreId; zh: string; en: string; zone: string; cutoff: number; tax_bps: number }
  tables: { id: TableId; seats: number }
  menu: { code: string; offer: string }
  days: {
    id: BusinessDayId
    date: BusinessDate
    opened: string
    closed: string | null
    report: string | null
  }
  sessions: { id: DiningSessionId; day_id: BusinessDayId; started: string; completed: string | null }
  contacts: { order_id: OrderId; cipher: string; ended: string | null }
  contact_store: { id: number; check_value: string }
  pickups: Omit<Collection, 'contact'> & { order_id: OrderId }
  quick_sessions: { session_id: DiningSessionId; day_id: BusinessDayId; pickup: number; mode: QuickMode }
  assignments: { session_id: DiningSessionId; table_id: TableId; released: string | null }
  orders: {
    id: OrderId
    session_id: DiningSessionId
    version: Version
    status: 'draft' | 'sent' | 'paid' | 'cancelled'
    created: string
  }
  items: { id: OrderItemId; order_id: OrderId; code: string }
  portions: {
    id: PortionId
    item_id: OrderItemId
    snapshot: string
    total: number
    tax: number
    seat_no: number | null
    status: PortionView['status']
    held_at: string | null
    original_offer: string | null
  }
  menu_draft: { id: number; version: number; revision: number; body: string }
  menu_versions: { revision: number; body: string }
  controls: { id: number; version: number; body: string }
  swaps: { original: PortionId; order_id: OrderId; replacement: string | null; feedback: string }
  stock_pools: {
    id: string
    remaining: number
    version: Generated<number>
    mode: Generated<string>
    cycle: Generated<number>
    quota: Generated<number>
  }
  stock_links: { code: string; pool_id: string }
  stock_debits: {
    position: number
    cycle: number
    portion_id: PortionId
    pool_id: string
    command_id: string
  }
  kitchen_batches: { command_id: string; order_id: OrderId; batch_no: number; created: string }
  tasks: {
    snapshot: string
    seat_no: number | null
    id: TaskId
    order_id: OrderId
    portion_id: PortionId
    command_id: string
    created: string
    status: 'pending'
  }
  kitchen_tickets: {
    command_id: string
    task_id: TaskId
    kind: 'change' | 'void'
    created: string
    reason: string
    approved_by: string | null
    seat_no: number | null
    original: string
    replacement: string | null
  }
  stock_returns: {
    position: number
    portion_id: PortionId
    command_id: string
    quantity: number
    reason: string
    approved_by: string
  }
  checks: { id: CheckId; order_id: OrderId; due: number; status: 'open' | 'paid' | 'cancelled' }
  payments: {
    id: PaymentId
    check_id: CheckId
    method: 'cash'
    tendered: number
    paid: number
    change: number
    at: string
  }
  commands: { id: string; fingerprint: string; result: string | null }
  audit: {
    seq: Generated<number>
    at: string
    day_id: BusinessDayId | null
    entity_id: string
    actor: string
    terminal: string
    kind: Action
    command_id: string
    request_id: string
    outcome: 'success' | 'failure'
    detail: string
  }
}
export type DB = Kysely<Schema>
export type Tx = Transaction<Schema>
export function newId<T extends string>(): T {
  return crypto.randomUUID() as unknown as T
}
