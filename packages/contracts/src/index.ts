import { Type as T, type Static } from 'typebox'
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
import type { Offer, PriceSnapshot } from '@dinehalo/pricing'
const id = T.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' })
const base = { commandId: id, terminal: T.String({ pattern: '^POS-[A-Za-z0-9-]{1,36}$' }) }
const day = { ...base, dayId: id }
const order = { ...day, orderId: id, version: T.Integer({ minimum: 1, maximum: 2147483647 }) }
const strict = { additionalProperties: false }
export const CommandSchema = T.Union([
  T.Object({ ...base, kind: T.Literal('openDay') }, strict),
  T.Object({ ...day, kind: T.Literal('closeDay') }, strict),
  T.Object({ ...day, kind: T.Literal('seat'), tableId: id }, strict),
  T.Object(
    {
      ...order,
      kind: T.Literal('add'),
      code: id,
      revision: T.Integer({ minimum: 1 }),
      choices: T.Array(id, { maxItems: 12 }),
    },
    strict,
  ),
  T.Object({ ...order, kind: T.Literal('send') }, strict),
  T.Object({ ...order, kind: T.Literal('cancelEmpty') }, strict),
  T.Object(
    {
      ...order,
      kind: T.Literal('cash'),
      checkId: id,
      tendered: T.Integer({ minimum: 1, maximum: 99999999 }),
    },
    strict,
  ),
])
export type Command = Static<typeof CommandSchema>
export type Action = Command['kind']
export type Receipt = {
  entityId: string
  change?: number
  version?: number
  portionId?: PortionId
  paymentId?: PaymentId
  checkId?: CheckId
}
export const messages = {
  INVALID: '请求格式错误',
  DAY_OPEN: '已有营业日',
  DAY_CLOSED: '请先开启或刷新营业日',
  UNFINISHED: '仍有未结桌台',
  OCCUPIED: '桌台已占用',
  NOT_FOUND: '找不到目标记录',
  VERSION_CONFLICT: '另一台终端已更新此单，请核对后重试',
  COMMAND_MISMATCH: '命令编号与原请求不符',
  INVALID_STATE: '当前状态不允许操作',
  EMPTY: '请先添加菜品',
  INVALID_CHOICES: '每组需选择一个有效选项',
  MENU_CHANGED: '菜单已更新，请重新选择',
  INSUFFICIENT: '现金不足',
  INTERNAL: '交易未完成，请核对记录',
  UNAVAILABLE: '服务不可用，结果待核对',
} as const
export type ErrorCode = keyof typeof messages
export type Failure = { code: ErrorCode; requestId: string }
export type Result = { ok: true; result: Receipt } | { ok: false; error: Failure }
export type Report = {
  orders: number
  subtotal: number
  tax: number
  due: number
  tendered: number
  change: number
  net: number
}
export type Day = {
  id: BusinessDayId
  date: BusinessDate
  opened: string
  closed: string | null
  report: Report | null
}
export type Payment = {
  id: PaymentId
  method: 'cash'
  tendered: number
  change: number
  paid: number
  at: string
}
export type OrderView = {
  id: OrderId
  dayId: BusinessDayId
  sessionId: DiningSessionId
  tableId: TableId
  version: Version
  status: 'draft' | 'sent' | 'paid' | 'cancelled'
  created: string
  total: number
  portions: (PriceSnapshot & { id: PortionId; itemId: OrderItemId })[]
  check: { id: CheckId; due: number; status: 'open' | 'paid' } | null
  payment: Payment | null
}
export type Task = {
  id: TaskId
  orderId: OrderId
  portionId: PortionId
  commandId: string
  created: string
  status: 'pending'
}
export type Audit = {
  seq: number
  at: string
  dayId: BusinessDayId | null
  entityId: string
  actor: string
  terminal: string
  kind: Action
  commandId: string
  requestId: string
  outcome: 'success' | 'failure'
  detail: string
}
export type State = {
  store: {
    id: StoreId
    zh: string
    en: string
    country: 'US'
    currency: 'USD'
    zone: string
    taxBps: number
  }
  tables: { id: TableId; seats: number }[]
  menu: Offer[]
  days: Day[]
  orders: OrderView[]
  tasks: Task[]
  audit: Audit[]
}
