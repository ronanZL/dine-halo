import { Type as T, type Static } from 'typebox'
import { Value } from 'typebox/value'
export * from './identity.ts'
export * from './m7.ts'
export * from './kitchen.ts'
import type { M7State, M7Totals } from './m7.ts'
import type { KitchenCarry, KitchenProgressOrder } from './kitchen.ts'
export * from './command-roles.ts'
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
import type { Offer, PriceSnapshot, Menu, Override, SharePiece, ShareRule } from '@dinehalo/pricing'
const id = T.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' })
export const demoStaff = ['Demo Lin', 'Demo Chen', 'Demo Wu', 'Demo Front'] as const
export type Staff = string
const demoNames = T.Union([
  T.Literal(demoStaff[0]),
  T.Literal(demoStaff[1]),
  T.Literal(demoStaff[2]),
  T.Literal(demoStaff[3]),
])
const seatNo = T.Union([T.Integer({ minimum: 1, maximum: 2147483647 }), T.Null()])
const choices = T.Array(id, { maxItems: 12 })
const strict = { additionalProperties: false }
export type ApprovalMode = 'relaxed' | 'tiered' | 'strict'
export const demoManager = 'Demo Chen'
const text = T.String({ maxLength: 160 })
const money = T.Integer({ minimum: 0, maximum: 9999999 })
const version = T.Integer({ minimum: 1, maximum: 2147483647 })
const limit = T.Integer({ minimum: 0, maximum: 10 })
const modifier = T.Object(
  {
    name: text,
    min: limit,
    max: limit,
    minKinds: limit,
    maxKinds: limit,
    perItem: limit,
    defaults: choices,
    options: T.Array(T.Object({ id, zh: text, en: text, extra: money }, strict), { maxItems: 10 }),
  },
  strict,
)
const product = T.Object(
  {
    id,
    alias: T.Optional(text),
    station: T.Optional(text),
    archived: T.Optional(T.Boolean()),
    storeOff: T.Optional(T.Boolean()),
    webOff: T.Optional(T.Boolean()),
    modifiers: T.Optional(T.Array(modifier, { maxItems: 5 })),
    code: id,
    zh: text,
    en: text,
    spec: text,
    units: T.Optional(T.Integer({ minimum: 1, maximum: 20 })),
    base: money,
    pool: id,
    categories: T.Array(text, { maxItems: 20 }),
    tax: T.Integer({ minimum: 0, maximum: 10000 }),
    template: T.Union([T.Literal('single'), T.Literal('lunch'), T.Literal('pair')]),
    lunchOnly: T.Boolean(),
    web: T.Optional(money),
    lunch: T.Optional(money),
    cross: T.Optional(money),
    fried: T.Optional(money),
    distinct: T.Optional(T.Boolean()),
    hidden: T.Optional(choices),
    soups: T.Optional(choices),
  },
  strict,
)
const menu = T.Object(
  {
    zone: text,
    cutoff: T.Integer({ minimum: 0, maximum: 23 }),
    hours: text,
    webHours: text,
    lunchHours: text,
    fried: money,
    products: T.Array(product, { minItems: 1, maxItems: 100 }),
  },
  strict,
)
export function validMenuShape(value: unknown): value is Menu {
  return Value.Check(menu, value)
}
const draftMenu = T.Object(
  {
    ...menu.properties,
    products: T.Array(
      T.Object({ ...product.properties, code: text, pool: text, units: T.Optional(money) }, strict),
      { minItems: 1, maxItems: 100 },
    ),
  },
  strict,
)
const paths = T.Optional(
  T.Array(
    T.Object(
      {
        group: id,
        option: id,
        position: T.Integer({ minimum: 1, maximum: 12 }),
        quantity: T.Literal(1),
        parent: T.Optional(id),
      },
      strict,
    ),
    { maxItems: 12 },
  ),
)
const fulfillment = T.Union([T.Literal('toGo'), T.Literal('eatIn')])
export type QuickMode = Static<typeof fulfillment>
export function normalizePhone(raw: string) {
  if (!/^\+?[0-9() .-]+$/.test(raw.trim())) return null
  const digits = raw.replace(/\D/g, '')
  if (raw.trim().startsWith('+') && !/^1\d{10}$/.test(digits)) return null
  return /^1?[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? digits.slice(-10) : null
}
const terminal = T.String({ pattern: '^POS-[A-Za-z0-9-]{1,36}$' })
const demoApprover = T.Literal(demoManager)
const contactPhone = {
  action: T.Union([T.Literal('seal'), T.Literal('search')]),
  terminal,
  phone: T.String({ maxLength: 32 }),
}
const contactOrder = {
  action: T.Union([T.Literal('view'), T.Literal('copy')]),
  terminal,
  orderId: id,
  version: T.Integer({ minimum: 1, maximum: 2147483647 }),
}
export const ContactSchema = T.Union([
  T.Object(contactPhone, strict),
  T.Object({ ...contactOrder, approvedBy: T.Optional(demoApprover) }, strict),
])
export const EmployeeContactSchema = T.Union([
  T.Object({ ...contactPhone, actor: id }, strict),
  T.Object({ ...contactOrder, actor: id, approvedBy: T.Optional(id) }, strict),
])
export type ContactRequest = Static<typeof ContactSchema> | Static<typeof EmployeeContactSchema>
export type ContactResult = { error?: ErrorCode; phone?: string; ids?: string[]; token?: string }
const booking = T.Object(
  {
    source: T.Union([T.Literal('phone'), T.Literal('counter')]),
    name: T.String({ minLength: 1, maxLength: 40 }),
    token: T.Optional(T.String({ maxLength: 256 })),
    keepContact: T.Optional(T.Boolean()),
    tail: T.Optional(T.String({ pattern: '^[0-9]{4}$' })),
    due: T.String({ minLength: 16, maxLength: 16 }),
  },
  strict,
)
export type Reservation = Static<typeof booking>
const reservation = T.Optional(booking)
const dish = {
  code: id,
  revision: T.Integer({ minimum: 1 }),
  choices,
  paths,
  basis: T.Optional(T.String({ maxLength: 4096 })),
  note: T.Optional(text),
}
const rate = T.Integer({ minimum: 0, maximum: 100000 })
const settings = T.Object(
  {
    approvalMode: T.Optional(T.Union([T.Literal('relaxed'), T.Literal('tiered'), T.Literal('strict')])),
    zh: text,
    en: text,
    address: text,
    city: text,
    region: text,
    postal: text,
    phone: text,
    logo: T.String({ maxLength: 140000 }),
    zone: text,
    cutoff: T.Integer({ minimum: 0, maximum: 23 }),
    hours: T.String({ maxLength: 1024 }),
    webHours: T.String({ maxLength: 1024 }),
    lunchHours: T.String({ maxLength: 1024 }),
    special: T.Array(T.Object({ date: text, hours: text }, strict), { maxItems: 100 }),
    defaultRate: T.Union([T.Null(), rate]),
    groups: T.Array(T.Object({ id, name: text, rate }, strict), { maxItems: 50 }),
    rules: T.Array(T.Object({ code: id, productId: T.Optional(id), group: id, rate }, strict), {
      maxItems: 1000,
    }),
  },
  strict,
)
export type Settings = Static<typeof settings>
export type SettingsHistory = { rows: SettingsVersion[]; logos: Record<string, string> }
export type SettingsVersion = {
  approvedBy: string
  version: number
  data: Settings
  at: string
  actor: string
  terminal: string
  reason: string
}
const servicePolicy = {
  version,
  handoff: T.Union([T.Literal('direct'), T.Literal('receiver'), T.Literal('manager')]),
  assistance: T.Union([T.Literal('open'), T.Literal('owner'), T.Literal('approval')]),
  credit: T.Union([T.Literal('item'), T.Literal('original'), T.Literal('last')]),
}
const serviceSchema = T.Object(servicePolicy, strict)
export type ServicePolicy = Static<typeof serviceSchema>
const serviceTarget = { sessionId: id, version, orderVersion: T.Union([version, T.Null()]) }
const groupTargets = T.Array(T.Object(serviceTarget, strict), { minItems: 2 })

const splitMode = T.Union([T.Literal('table'), T.Literal('seat')])
const splitTargets = T.Array(T.Object({ orderId: id, version }, strict), { minItems: 1 })
const splitBill = T.Object(
  { id: T.Optional(id), name: T.Optional(T.String({ maxLength: 40 })), portionIds: T.Array(id) },
  strict,
)
const billIndex = T.Integer({ minimum: 0, maximum: 2147483647 })
const shareRule = T.Object(
  {
    portionIds: T.Array(id, { minItems: 1 }),
    method: T.Union([
      T.Literal('people'),
      T.Literal('selected'),
      T.Literal('equal'),
      T.Literal('percent'),
      T.Literal('weights'),
      T.Literal('amounts'),
      T.Literal('single'),
      T.Literal('remainder'),
    ]),
    targets: T.Array(
      T.Object(
        {
          bill: billIndex,
          value: T.Optional(version),
          seats: T.Optional(T.Array(T.String({ minLength: 1, maxLength: 64 }))),
        },
        strict,
      ),
      { minItems: 1 },
    ),
    extras: T.Optional(T.Array(billIndex, { maxItems: 100000 })),
  },
  strict,
)
const demoActor = T.Optional(demoNames)
function commandSchema<
  S extends typeof id | typeof demoNames,
  A extends typeof id | typeof demoApprover,
  B extends typeof id | typeof demoActor,
>(staff: S, approver: A, actor: B) {
  const base = {
    actor,
    commandId: id,
    terminal,
  }
  const day = { ...base, dayId: id }
  const order = {
    ...day,
    assistedBy: T.Optional(staff),
    orderId: id,
    version: T.Integer({ minimum: 1, maximum: 2147483647 }),
  }
  const authorization = {
    reason: T.Optional(T.String({ maxLength: 160 })),
    approvedBy: T.Optional(approver),
  }
  const restock = T.Object({ ...authorization, unprepared: T.Boolean() }, strict)
  const management = { ...base, ...authorization, revision: version }
  const late = { ...authorization, scope: T.Optional(T.String({ maxLength: 8192 })) }
  const grouped = { ...day, groupId: id, targets: groupTargets }
  const scenario = T.Union([
    T.Literal('success'),
    T.Literal('decline'),
    T.Literal('timeout'),
    T.Literal('late'),
    T.Literal('lost'),
  ])
  const shares = T.Array(
    T.Object({ billId: id, principal: T.Integer({ minimum: 1, maximum: 99999999 }) }, strict),
    { maxItems: 500 },
  )
  const amount = T.Integer({ minimum: 0, maximum: 99999999 })
  const selection = { ...day, planId: id, quote: T.String({ minLength: 1, maxLength: 512 }) }
  return T.Union([
    T.Object(
      {
        ...selection,
        kind: T.Literal('takePayment'),
        method: T.Union([T.Literal('cash'), T.Literal('card')]),
        shares,
        tip: T.Union([amount, T.Null()]),
        tendered: amount,
        reviewed: T.Optional(T.Boolean()),
        scenario,
      },
      strict,
    ),
    T.Object(
      {
        ...day,
        ...authorization,
        kind: T.Literal('adjustPayment'),
        paymentId: id,
        revision: version,
        action: T.Union([T.Literal('tip'), T.Literal('void'), T.Literal('refund')]),
        shares,
        tip: amount,
        scenario,
      },
      strict,
    ),
    T.Object(
      {
        ...day,
        ...authorization,
        kind: T.Literal('paymentReview'),
        operationId: id,
        result: T.Union([T.Literal('succeeded'), T.Literal('notApplied')]),
      },
      strict,
    ),
    T.Object(
      {
        ...day,
        kind: T.Literal('paymentDevice'),
        deviceId: id,
        diningAfter: T.Boolean(),
        quickAfter: T.Boolean(),
      },
      strict,
    ),
    T.Object(
      {
        ...selection,
        kind: T.Literal('payBills'),
        billIds: T.Array(id, { minItems: 1 }),
        tendered: T.Integer({ minimum: 1, maximum: 99999999 }),
        reviewed: T.Optional(T.Boolean()),
        requireReceipt: T.Optional(T.Boolean()),
      },
      strict,
    ),
    T.Object(
      { ...selection, kind: T.Literal('assignPending'), billIds: T.Array(id), portionId: id },
      strict,
    ),
    T.Object(
      {
        ...day,
        kind: T.Literal('notePaid'),
        portionId: id,
        note: T.String({ minLength: 1, maxLength: 160 }),
      },
      strict,
    ),
    T.Object({ ...order, kind: T.Literal('addOn') }, strict),
    T.Object({ ...base, kind: T.Literal('changeLimit'), previous: version, amount: version }, strict),
    T.Object({ ...base, kind: T.Literal('splitMode'), mode: splitMode, previous: splitMode }, strict),
    T.Object({ ...day, kind: T.Literal('resetSplit'), targets: splitTargets }, strict),
    T.Object(
      {
        ...day,
        kind: T.Literal('saveSplit'),
        targets: splitTargets,
        bills: T.Array(splitBill),
        rules: T.Optional(T.Array(shareRule)),
        confirm: T.Boolean(),
      },
      strict,
    ),
    T.Object(
      { ...day, kind: T.Literal('mergeTables'), targets: groupTargets, server: T.Optional(staff) },
      strict,
    ),
    T.Object(
      {
        ...grouped,
        kind: T.Literal('unmergeTables'),
        restore: T.Optional(
          T.Array(
            T.Object({ sessionId: id, server: T.Optional(staff), tableId: T.Optional(id) }, strict),
          ),
        ),
      },
      strict,
    ),
    T.Object(
      {
        ...grouped,
        kind: T.Literal('vacateTable'),
        tableId: id,
        toTableId: id,
        portionIds: T.Array(id),
      },
      strict,
    ),
    T.Object({ ...day, kind: T.Literal('clearVacancy'), vacancyId: id }, strict),
    T.Object({ ...order, kind: T.Literal('resolveShared'), portionId: id }, strict),
    T.Object({ ...base, kind: T.Literal('servicePolicy'), ...serviceSchema.properties }, strict),
    T.Object({ ...day, kind: T.Literal('moveTable'), ...serviceTarget, tableId: id }, strict),
    T.Object(
      {
        ...day,
        kind: T.Literal('handoff'),
        targets: T.Array(T.Object(serviceTarget, strict), { minItems: 1 }),
        server: staff,
        policyVersion: version,
        confirmedBy: T.Optional(staff),
        approvedBy: T.Optional(approver),
      },
      strict,
    ),
    T.Object({ ...management, kind: T.Literal('settings'), data: settings, version: money }, strict),
    T.Object(
      { ...management, kind: T.Literal('activate'), menu, draftVersion: T.Optional(money) },
      strict,
    ),
    T.Object(
      { ...management, kind: T.Literal('saveMenu'), menu: draftMenu, draftVersion: money },
      strict,
    ),
    T.Object(
      {
        ...management,
        kind: T.Literal('override'),
        target: text,
        channel: T.Union([T.Literal('all'), T.Literal('store'), T.Literal('web')]),
        minutes: T.Integer({ minimum: 0, maximum: 525600 }),
        amount: T.Union([money, T.Null()]),
        remove: T.Boolean(),
      },
      strict,
    ),
    T.Object(
      {
        ...base,
        ...authorization,
        kind: T.Literal('adjust'),
        pool: id,
        version,
        amount: money,
        mode: T.Union([
          T.Literal('total'),
          T.Literal('daily'),
          T.Literal('temporary'),
          T.Literal('unlimited'),
          T.Literal('add'),
          T.Literal('set'),
        ]),
      },
      strict,
    ),
    T.Object(
      {
        ...order,
        ...authorization,
        kind: T.Literal('discount'),
        billId: T.Optional(id),
        portionId: T.Optional(id),
        mode: T.Union([T.Literal('fixed'), T.Literal('percent'), T.Literal('remove')]),
        value: money,
      },
      strict,
    ),
    T.Object({ ...order, ...authorization, kind: T.Literal('endSwap'), portionId: id }, strict),
    T.Object({ ...base, kind: T.Literal('openDay') }, strict),
    T.Object({ ...day, kind: T.Literal('confirmCash'), paymentId: id }, strict),
    T.Object(
      {
        ...day,
        kind: T.Literal('closeDay'),
        kitchenReview: T.Optional(T.String({ pattern: '^[0-9a-f]{64}$' })),
        carry: T.Optional(T.Array(id)),
        revision: T.Optional(T.Integer({ minimum: 0 })),
        clear: T.Optional(T.Array(T.Object({ sessionId: id, version }, strict), { minItems: 1 })),
        vacancies: T.Optional(T.Array(id, { minItems: 1, uniqueItems: true })),
      },
      strict,
    ),
    T.Object({ ...day, kind: T.Literal('quick'), reservation, mode: fulfillment, ...dish }, strict),
    T.Object(
      {
        ...order,
        kind: T.Literal('pickup'),
        step: T.Union([T.Literal('ready'), T.Literal('undo'), T.Literal('collect')]),
        reason: T.Optional(text),
      },
      strict,
    ),
    T.Object({ ...order, kind: T.Literal('changeMode'), reservation, mode: fulfillment }, strict),
    // Pre-013 successful requests lack guests. Require it after receipt lookup.
    T.Object({ ...day, kind: T.Literal('seat'), tableId: id, guests: T.Optional(version) }, strict),
    T.Object(
      {
        ...day,
        kind: T.Literal('guests'),
        sessionId: id,
        version,
        action: T.Union([T.Literal('add'), T.Literal('leave'), T.Literal('correct')]),
        count: version,
      },
      strict,
    ),
    T.Object({ ...day, kind: T.Literal('continueDining'), sessionId: id, version }, strict),
    T.Object(
      {
        ...day,
        kind: T.Literal('clearTables'),
        targets: T.Array(T.Object({ sessionId: id, version }, strict), { minItems: 1 }),
      },
      strict,
    ),
    T.Object(
      {
        ...base,
        kind: T.Literal('clearMode'),
        version,
        mode: T.Union([T.Literal('auto'), T.Literal('manual')]),
      },
      strict,
    ),
    T.Object(
      {
        ...order,
        kind: T.Literal('add'),
        shared: T.Optional(T.Boolean()),
        ...dish,
        replaces: T.Optional(id),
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
        paths,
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
        kitchen: T.Optional(
          T.Array(T.Union([T.Literal('unused'), T.Literal('keep'), T.Literal('redo')]), {
            minItems: 2,
            maxItems: 2,
          }),
        ),
        swap: T.Optional(T.Boolean()),
      },
      strict,
    ),
    T.Object({ ...order, kind: T.Literal('cancelSent'), ...authorization }, strict),
    T.Object({ ...order, kind: T.Literal('cancelDraft') }, strict),
    // Legacy requests without IDs can only replay an existing success.
    T.Object({ ...order, kind: T.Literal('holdPortion'), portionId: id }, strict),
    T.Object({ ...order, kind: T.Literal('resumePortion'), portionId: id }, strict),
    T.Object({ ...order, ...late, kind: T.Literal('firePortion'), portionId: id }, strict),
    T.Object(
      { ...order, ...late, kind: T.Literal('send'), portionIds: T.Optional(T.Array(id)) },
      strict,
    ),
    T.Object({ ...order, kind: T.Literal('cancelEmpty') }, strict),
    T.Object(
      {
        ...order,
        kind: T.Literal('cash'),
        reviewed: T.Optional(T.Boolean()),
        requireReceipt: T.Optional(T.Boolean()),
        checkId: id,
        expectedCheck: T.Optional(
          T.Object({ version, due: T.Integer({ minimum: 0, maximum: 99999999 }) }, strict),
        ),
        tendered: T.Integer({ minimum: 1, maximum: 99999999 }),
      },
      strict,
    ),
  ])
}
export const CommandSchema = commandSchema(demoNames, demoApprover, demoActor)
// Validate after Store Core has rejected caller identity claims and bound trusted credentials.
export const EmployeeCommandSchema = commandSchema(id, id, id)
export function validEmployeeCommand(input: unknown): input is Command {
  return Value.Check(EmployeeCommandSchema, input)
}
export function validEmployeeContact(input: unknown): input is ContactRequest {
  return Value.Check(EmployeeContactSchema, input)
}
// Legacy local commands may omit the actor. Authenticated commands require it at runtime.
type InternalCommand<C> = C extends { actor: string } ? Omit<C, 'actor'> & { actor?: string } : never
export type Command = InternalCommand<Static<typeof EmployeeCommandSchema>>
export type Action = Command['kind'] | 'contact'
export type Receipt = {
  sessionId?: DiningSessionId
  sessionVersion?: number
  cleared?: { sessionId: DiningSessionId; tableId: TableId; version: number }[]
  pickup?: number
  entityId: string
  change?: number
  version?: number
  portionId?: PortionId
  portionIds?: PortionId[]
  batchNo?: number
  paymentId?: PaymentId
  checkId?: CheckId
  checkVersion?: number
  settlements?: PaymentAllocation[]
}
export const messages = {
  PAID_LOCK: '已有实收，请核对已付份额',
  CHANGE_REVIEW: '请核对大额找零',
  CONTACT_REQUIRED: '电话预约需要完整电话号码',
  CONTACT_INVALID: '请核对完整北美电话号码或重新录入',
  CONTACT_UNAVAILABLE: '联系方式不可用，请核对号码保留期限和门店密钥',
  INVALID_SETTINGS: '门店设置无效，请核对资料、时段及税率',
  BAD_RESERVATION: '请核对取餐名、订单来源和用餐方式',
  PICKUP_TIME: '请选择本营业日内尚未到达且唯一的门店时间',
  PICKUP_BLOCKED: '取餐状态已变化，请核对备餐、付款及交付记录',
  PICKUP_REVIEW: '待取清单有变化，请重新核对后日结',
  INVALID_MENU: '请核对菜单配置、临时调价与未送商品',
  DISCOUNT_LOCK: '请先撤销整单优惠，再调整菜品',
  WHOLE_SET: '请核实两道菜的制作情况，换主菜须整套退菜重录',
  CLOSED_WINDOW: '当前时段不可加菜，请选择其他商品',
  PAUSED: '商品或选项停售，请重新核对',
  LATE: '已过午市，请重新核对本批并取得经理批准',
  INVALID: '请求格式错误',
  DAY_OPEN: '已有营业日',
  SHIFT_REQUIRED: '请先进入钱箱开班，再办理这笔收付款',
  DAY_CLOSED: '请先开启或刷新营业日',
  UNFINISHED: '仍有未结订单，请先结账或撤单',
  OCCUPIED: '桌台已占用',
  NOT_FOUND: '找不到目标记录',
  VERSION_CONFLICT: '另一台终端已更新此单，请核对后重试',
  COMMAND_MISMATCH: '命令编号与原请求不符',
  REASON_REQUIRED: '请填写改退原因',
  SPLIT_INCOMPLETE: '请先分配全部已送菜品并确认分账',
  SPLIT_LINKED: '请先核对全部关联原单或解除合账',
  INVALID_SPLIT: '分账无效，请核对未付原账与所选份',
  GROUP_REQUIRED: '请按完整合桌操作',
  GROUP_BLOCKED: '请先处理跨桌共享份、账单或付款',
  LAST_TABLE: '至少保留一张活动桌',
  LOCATION_REQUIRED: '请指定余客与全部待送菜品的位置',
  FORBIDDEN: '仅限本桌负责人操作',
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
  KITCHEN_ROUTE: '厨房路由缺失或冲突，请核对档口配置',
  KITCHEN_PENDING: '请先完成厨房核对',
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
export type Failure = { code: ErrorCode; requestId: string; shortage?: Shortage; kitchen?: string }
export type Result = { ok: true; result: Receipt } | { ok: false; error: Failure }
export type DayMetrics = {
  guests: number
  unknownGuests: number
  sessions: number
  opens: number
  moves: number
  merges: number
  unmerges: number
  cancelled: number
  checks: number
  splits: number
  joins: number
  payments: number
  returns: number
  returnAmount: number
  adjustments: number
  diningSales: number
  perGuest: number | null
  emptyVoids: number
  unsentVoids: number
  sentVoids: number
  orderIds: string[]
  paymentIds: string[]
  events: { kind: string; at: string; actor: string; terminal: string; detail: string }[]
}
export type Report = {
  sources?: { external: number; fees: number; principal: number }
  m7?: M7Totals
  metrics?: DayMetrics
  byService?: Record<QuickMode | 'table', number> & { pickup?: number }
  gross?: number
  discount?: number
  orders: number
  subtotal: number
  tax: number
  due: number
  tendered: number
  change: number
  net: number
}
export type Day = {
  zone?: string
  cutoff?: number
  estimated?: number
  id: BusinessDayId
  date: BusinessDate
  opened: string
  closed: string | null
  report: Report | null
}
export type CheckAllocation = {
  portionId: PortionId
  subtotal: number
  discount: number
  tax: number
  total: number
}
export type PaymentAllocation = { checkId: CheckId; amount: number }
export type Payment = {
  external?: { source: 'web' | 'platform'; amount: number }
  tableId: TableId | null
  collectedBy: string | null
  id: PaymentId
  allocations: PaymentAllocation[]
  method: 'cash'
  tendered: number
  change: number
  paid: number
  at: string
}
export type PortionView = PriceSnapshot & {
  paid?: number
  shared: boolean
  originTableId: TableId | null
  enteredBy: string | null
  creditedTo: string | null
  id: PortionId
  itemId: OrderItemId
  seatNo: number | null
  heldAt: string | null
  status: 'unsent' | 'sent' | 'cancelled'
  offer: Offer | null
  canRestock: boolean
}
export type Collection = {
  contact?: boolean
  source: Reservation['source']
  name: string | null
  tail: string | null
  due: string | null
  zone: string
  queued: string | null
  ready: string | null
  collected: string | null
  actor: string | null
  terminal: string | null
}
export type OrderView = {
  splitPaid?: number
  originalServer: string | null
  server: string | null
  collection: Collection | null
  id: OrderId
  dayId: BusinessDayId
  sessionId: DiningSessionId
  tableId: TableId | null
  pickup: number | null
  mode: QuickMode | null
  version: Version
  status: 'draft' | 'sent' | 'paid' | 'cancelled'
  created: string
  total: number
  unsentCount: number
  portions: PortionView[]
  check: {
    id: CheckId
    due: number
    version: number
    allocations: CheckAllocation[]
    status: 'open' | 'paid' | 'cancelled'
  } | null
  payment: Payment | null
}
export type Task = {
  tableId: TableId | null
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
  tableId: TableId | null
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
export type Catalog = {
  revision: number
  draft: { version: number; revision: number; menu: Menu } | null
  history: Menu[]
  overrides: Override[]
  pools: { id: string; remaining: number; version: number; mode: string; cycle: number; quota: number }[]
  swaps: { original: string; replacement: string | null; feedback: string; order_id: string }[]
}
export type DiningGroup = {
  id: string
  sessionIds: DiningSessionId[]
  tableIds: TableId[]
  guests: number
  present: number
  unknown: number
  paid: number
  due: number
  started: string
  settledAt: string | null
  blockers: string[]
}
export type DiningView = {
  groupId: string | null
  sourceTableId: TableId
  previousServer: string | null
  originalServer: string | null
  orderVersion: number | null
  sessionId: DiningSessionId
  tableId: TableId
  version: number
  started: string
  settledAt: string | null
  guests: number | null
  present: number | null
  server: string | null
  orderId: OrderId | null
  ticket: string
  paid: number
  lastPayment: Payment | null
}
export type SplitBill = {
  pieces?: SharePiece[]
  id: string
  number: number
  name: string
  portionIds: string[]
  subtotal: number
  discount: number
  tax: number
  total: number
  sourceCheckIds: string[]
}
export type SettledLine = {
  orderId: string
  portionId: string
  origin: string
  tableId: string
  subtotal: number
  discount: number
  tax: number
  total: number
}
export type Settlement = {
  id: string
  planId: string
  dayId: string
  at: string
  actor: string
  terminal: string
  tendered: number
  paid: number
  change: number
  bills: (SplitBill & { lines: SettledLine[] })[]
}
export type SplitPlan = {
  quote?: string
  pending?: { portionId: string; billIds: string[] }[]
  rules?: ShareRule[]
  id: string
  version: number
  orderIds: string[]
  confirmed: boolean
  bills: SplitBill[]
  unassigned: string[]
}
export type State = {
  drawer?: { account: string; stage: string; legacy: boolean }
  dispatchFirst?: boolean
  m7?: M7State
  kitchenAlerts?: { warning: number; overdue: number; printing: number; notices: number }
  kitchenProgress?: KitchenProgressOrder[]
  serviceStaff?: { id: string; name: string; active: boolean }[]
  settlements?: Settlement[]
  changeLimit?: number
  changeConfigured?: boolean
  paidNotes?: { portionId: string; note: string; actor: string; at: string }[]
  splitMode?: 'table' | 'seat'
  splits?: SplitPlan[]
  groups?: DiningGroup[]
  vacancies?: { id: string; tableId: TableId; at: string }[]
  service?: ServicePolicy
  dining?: { mode: 'manual' | 'auto'; version: number; sessions: DiningView[] }
  settings?: SettingsVersion[]
  capabilities?: { quickOrders: boolean; pickup?: boolean; contacts?: boolean }
  catalog: Catalog
  store: {
    cutoff: number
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
  closing?: {
    kitchen?: KitchenCarry
    revision: number
    pending?: { commandId: string; paymentId: string; terminal: string; paid: number }[]
  }
  days: Day[]
  orders: OrderView[]
  tasks: Task[]
  tickets: KitchenTicket[]
  audit: Audit[]
}
