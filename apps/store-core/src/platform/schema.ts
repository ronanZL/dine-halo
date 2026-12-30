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
import type {
  ServicePolicy,
  Collection,
  Action,
  QuickMode,
  PortionView,
  EmployeeRole,
} from '@dinehalo/contracts'
export interface Schema {
  m7_config: { key: string; value: string }
  m7_ops: { id: string; body: string }
  kitchen_config: { id: number; version: number; body: string }
  kitchen_work: {
    id: string
    task_id: TaskId
    order_id: OrderId
    portion_id: PortionId
    component: string
    station: string
    version: number
    progress: 'pending' | 'unknown' | 'started' | 'completed' | 'stopped'
    active: number
    notice: 'change' | 'void' | null
    ack: number
    checked: number
    fired: number
    body: string
    previous: string | null
  }
  kitchen_jobs: {
    id: string
    work_id: string | null
    kind: 'production' | 'change' | 'receipt' | 'test'
    printer: string
    body: string
    status:
      | 'pending'
      | 'sending'
      | 'unsent'
      | 'unknown'
      | 'submitted'
      | 'stopped'
      | 'expired'
      | 'resolved'
      | 'manual'
    created: number
    first_failure: number | null
    slot: number
    original: string | null
    detail: string
    version: number
  }
  kitchen_attempts: { seq: Generated<number>; job_id: string; at: number; event: string; detail: string }
  kitchen_handoffs: { order_id: OrderId; at: number; actor: string; device: string }
  kitchen_carry: { day_id: BusinessDayId; at: number; actor: string; body: string }
  kitchen_events: {
    seq: Generated<number>
    at: number
    actor: string
    device: string
    command_id: string
    action: string
    target: string
    detail: string
  }
  identity_config: { id: number; length: 4 | 6; key_check: string; recovery: string }
  employees: {
    id: string
    name: string
    role: EmployeeRole
    active: number
    temporary: number
    pin: string | null
    stations: Generated<string>
  }
  identity_devices: { id: string; name: string; secret: string; limits: string }
  identity_sessions: { token: string; device_id: string; employee_id: string; expires: number }
  identity_reserved: { pin: string; until_ms: number }
  identity_receipts: { id: string; fingerprint: string; result: string }
  identity_pairs: { code: string; name: string; expires: number; issuer: string }
  identity_audit: {
    seq: Generated<number>
    at: number
    action: string
    actor: string
    target: string
    device: string
    detail: string
    success: number
  }
  settlements: {
    id: PaymentId
    day_id: BusinessDayId
    plan_id: string
    command_id: string
    at: string
    actor: string
    terminal: string
    tendered: number
    paid: number
    change: number
  }
  paid_bills: { bill_id: string; settlement_id: PaymentId; detail: string }
  paid_lines: {
    bill_id: string
    portion_id: PortionId
    order_id: OrderId
    subtotal: number
    discount: number
    tax: number
    total: number
    origin: string
    table_id: TableId
  }
  pending_bills: { portion_id: PortionId; bill_id: string }
  cash_settings: { id: number; amount: number; configured: number }
  paid_notes: { command_id: string; portion_id: PortionId; note: string; actor: string; at: string }
  split_quotes: { plan_id: string; token: string }
  split_policy: { id: number; mode: 'table' | 'seat' }
  split_orders: {
    order_id: OrderId
    mode: 'table' | 'seat'
    plan_id: string | null
    version: number | null
  }
  split_bills: { id: string; number: Generated<number> }
  split_plans: { id: string; version: number; command_id: string; automatic: number; document: string }
  dining_groups: { id: string; day_id: BusinessDayId; created: string; ended: string | null }
  group_members: {
    group_id: string
    session_id: DiningSessionId
    source: TableId
    location: TableId
    previous_server: string | null
    position: number
    ended: string | null
  }
  vacancies: { id: string; group_id: string; table_id: TableId; at: string; cleared: string | null }
  shared_portions: { portion_id: PortionId; group_id: string; resolved: string | null }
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
  service_policy: ServicePolicy & { id: number }
  service_origins: { session_id: DiningSessionId; server: string | null }
  portion_service: {
    portion_id: PortionId
    table_id: TableId | null
    entered_by: string | null
    credited_to: string | null
  }
  payment_service: { payment_id: PaymentId; table_id: TableId | null; collected_by: string | null }
  task_service: { task_id: TaskId; table_id: TableId | null }
  ticket_service: { command_id: string; table_id: TableId | null }
  dining_policy: { id: number; mode: 'auto' | 'manual'; version: number }
  dining_sessions: {
    session_id: DiningSessionId
    version: number
    guests: number | null
    present: number | null
    server: string | null
    settled_at: string | null
  }
  sessions: { id: DiningSessionId; day_id: BusinessDayId; started: string; completed: string | null }
  contacts: { order_id: OrderId; cipher: string; ended: string | null }
  contact_store: { id: number; check_value: string }
  pickups: Omit<Collection, 'contact'> & { order_id: OrderId }
  quick_sessions: { session_id: DiningSessionId; day_id: BusinessDayId; pickup: number; mode: QuickMode }
  assignments: {
    id: Generated<number>
    session_id: DiningSessionId
    table_id: TableId
    assigned: string
    released: string | null
  }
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
  kitchen_legacy: {
    task_id: TaskId
    reviewed_at: number | null
    reviewer: string | null
    reason: string | null
  }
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
  checks: {
    id: CheckId
    order_id: OrderId
    due: number
    version: Generated<number>
    status: 'open' | 'paid' | 'cancelled'
  }
  check_allocations: {
    check_id: CheckId
    portion_id: PortionId
    subtotal: number
    discount: number
    tax: number
    total: number
  }
  payment_allocations: { payment_id: PaymentId; check_id: CheckId; amount: number }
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
