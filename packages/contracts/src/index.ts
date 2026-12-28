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
const seatNo = T.Union([T.Integer({ minimum: 1, maximum: 2147483647 }), T.Null()])
const choices = T.Array(id, { maxItems: 12 })
const strict = { additionalProperties: false }
export type ApprovalMode = 'relaxed' | 'tiered' | 'strict'
export const demoManager = 'Demo Chen'
const authorization = {
  reason: T.Optional(T.String({ maxLength: 160 })),
  approvedBy: T.Optional(T.Literal(demoManager)),
}
const restock = T.Object({ ...authorization, unprepared: T.Boolean() }, strict)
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
      choices,
      seatNo: T.Optional(seatNo),
    },
    strict,
  ),
  T.Object(
    {
      ...order,
      kind: T.Literal('editPortion'),
      ...authorization,
      portionId: id,
      seatNo,
      choices: T.Optional(choices),
    },
    strict,
  ),
  T.Object(
    {
      ...order,
      kind: T.Literal('cancelPortion'),
      portionId: id,
      ...authorization,
      restock: T.Optional(restock),
    },
    strict,
  ),
  T.Object({ ...order, kind: T.Literal('cancelSent'), ...authorization }, strict),
  T.Object({ ...order, kind: T.Literal('cancelDraft') }, strict),
  // Legacy requests without IDs can only replay an existing success.
  T.Object({ ...order, kind: T.Literal('holdPortion'), portionId: id }, strict),
  T.Object({ ...order, kind: T.Literal('resumePortion'), portionId: id }, strict),
  T.Object({ ...order, kind: T.Literal('firePortion'), portionId: id }, strict),
  T.Object({ ...order, kind: T.Literal('send'), portionIds: T.Optional(T.Array(id)) }, strict),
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
  portionIds?: PortionId[]
  batchNo?: number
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
  REASON_REQUIRED: '请填写改退原因',
  APPROVAL_REQUIRED: '此操作需演示经理批准',
  RESTOCK_APPROVAL_REQUIRED: '返还可售份数需演示经理单独批准',
  RESTOCK_REASON_REQUIRED: '请填写返还原因',
  NOT_UNPREPARED: '仅确认未制作时可返还',
  NO_DEBIT: '原份没有扣减记录，无法返还',
  INVALID_STATE: '当前状态不允许操作',
  PORTION_HELD: '本批含暂缓菜品，请先恢复或单独叫起',
  EMPTY: '请选择待送菜品',
  SELECTION_REQUIRED: '请刷新收银终端并确认本批菜品',
  DUPLICATE_PORTION: '本批包含重复份号，请重新选择',
  UNSENT: '仍有未送菜品，请先送厨或撤销',
  STOCK_SHORTAGE: '可售份数不足，本批未送出',
  STOCK_MISSING: '未配置可售份数，本批未送出',
  INVALID_CHOICES: '每组需选择一个有效选项',
  INVALID_SEAT: '座位超出本桌范围',
  ORIGINAL_MENU_MISSING: '无法核实原菜单，请核对该份，暂不能改配',
  MENU_CHANGED: '菜单已更新，请重新选择',
  INSUFFICIENT: '现金不足',
  INTERNAL: '交易未完成，请核对记录',
  UNAVAILABLE: '服务不可用，结果待核对',
} as const
export type ErrorCode = keyof typeof messages
export type Shortage = { codes: string[]; required: number; remaining: number }
export type Failure = { code: ErrorCode; requestId: string; shortage?: Shortage }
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
export type PortionView = PriceSnapshot & {
  id: PortionId
  itemId: OrderItemId
  seatNo: number | null
  heldAt: string | null
  status: 'unsent' | 'sent' | 'cancelled'
  offer: Offer | null
  canRestock: boolean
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
  unsentCount: number
  portions: PortionView[]
  check: { id: CheckId; due: number; status: 'open' | 'paid' | 'cancelled' } | null
  payment: Payment | null
}
export type Task = {
  batchNo: number
  seatNo: number | null
  snapshot: PriceSnapshot
  id: TaskId
  orderId: OrderId
  portionId: PortionId
  commandId: string
  created: string
  status: 'pending'
}
export type KitchenTicket = {
  commandId: string
  taskId: TaskId
  kind: 'change' | 'void'
  created: string
  reason: string
  approvedBy: string | null
  seatNo: number | null
  before: PriceSnapshot
  after: PriceSnapshot | null
  restock: { quantity: number; reason: string; approvedBy: string } | null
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
    approvalMode: ApprovalMode
    id: StoreId
    zh: string
    en: string
    country: 'US'
    currency: 'USD'
    zone: string
    taxBps: number
  }
  tables: { id: TableId; seats: number }[]
  stock: { code: string; poolId: string; remaining: number }[]
  menu: Offer[]
  days: Day[]
  orders: OrderView[]
  tasks: Task[]
  tickets: KitchenTicket[]
  audit: Audit[]
}
