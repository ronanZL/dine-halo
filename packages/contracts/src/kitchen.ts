import { Type as T, type Static } from 'typebox'
import { Value } from 'typebox/value'
export type WorkView = {
  id: string
  taskId: string
  orderId: string
  portionId: string
  component: string
  station: string
  version: number
  progress: 'pending' | 'unknown' | 'started' | 'completed' | 'stopped'
  active: boolean
  notice: 'change' | 'void' | null
  ack: boolean
  checked: boolean
  fired: number
  body: Omit<WorkBody, 'printers' | 'ruleIds'>
  previous: Omit<WorkBody, 'printers' | 'ruleIds'> | null
  currentTable: string | null
  alert: 'none' | 'warning' | 'overdue'
  delivered: boolean
}
export type WorkBoard = { ok: true; items: WorkView[]; groups: string[][]; now: number }
export type KitchenCarry = { token: string; printing: string[]; notices: string[]; legacy: string[] }
export type PackBoard = {
  ok: true
  orders: {
    orderId: string
    version: number
    tableId: string | null
    pickup: number | null
    mode: 'table' | 'toGo' | 'eatIn'
    paid: boolean
    ready: boolean
    eligible: boolean
    missing: number
    items: WorkView[]
  }[]
}
export type JobView = {
  id: string
  workId: string | null
  kind: string
  status: string
  version: number
  created: number
  printer: string
  original: string | null
  detail: string
  lines: string[]
  attempts: { at: number; event: string; detail: string }[]
}
export type PrintBoard = { ok: true; jobs: JobView[]; printers: string[] }

const strict = { additionalProperties: false }
const id = T.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' })
const code = T.String({ minLength: 1, maxLength: 48, pattern: '^\\S+$' })
const text = T.String({ minLength: 1, maxLength: 160, pattern: '^[^\\r\\n\\x00]+$' })
const version = T.Integer({ minimum: 0 })
const minutes = T.Integer({ minimum: 1, maximum: 1440 })
const rule = {
  id: code,
  station: code,
  service: T.Optional(
    T.Union([T.Literal('table'), T.Literal('eatIn'), T.Literal('toGo'), T.Literal('pickup')]),
  ),
}
const printer = T.Object(
  {
    id: code,
    kind: T.Union([T.Literal('tcp'), T.Literal('windows')]),
    address: text,
    width: T.Union([T.Literal(58), T.Literal(80)]),
    language: T.Union([T.Literal('zh'), T.Literal('en'), T.Literal('both')]),
    large: T.Boolean(),
  },
  strict,
)
const config = T.Object(
  {
    stations: T.Array(
      T.Object(
        {
          id: code,
          mode: T.Union([T.Literal('paper'), T.Literal('display'), T.Literal('both')]),
          printers: T.Array(code, { maxItems: 16 }),
          warningMinutes: minutes,
          overdueMinutes: minutes,
        },
        strict,
      ),
      { maxItems: 100 },
    ),
    printers: T.Array(printer, { maxItems: 100 }),
    rules: T.Array(
      T.Union([
        T.Object({ ...rule, category: text }, strict),
        T.Object({ ...rule, productId: text, componentId: T.Optional(text) }, strict),
      ]),
      { maxItems: 2000 },
    ),
    receiptPrinter: T.Optional(code),
    autoReceipt: T.Boolean(),
    requirePackCheck: T.Optional(T.Boolean()),
  },
  strict,
)
export type KitchenConfig = Static<typeof config>
export type KitchenPreview = {
  productId: string
  code: string
  componentId: string
  service: string
  station: string
  printers: string[]
  ruleIds: string[]
  issue?: string
}
export type WorkBody = {
  approvedBy?: string
  remakeOf?: string
  loss?: string
  productId: string
  code: string
  zh: string
  en: string
  spec: string
  note: string
  options: string[]
  modifiers: string[]
  mode: 'paper' | 'display' | 'both'
  warningMinutes: number
  overdueMinutes: number
  printers: KitchenConfig['printers']
  configVersion: number
  ruleIds: string[]
  tableId: string | null
  pickup: number | null
  seat: number | null
  batchNo: number
  reason: string | null
}
const request = T.Union([
  T.Object({ action: T.Literal('packing') }, strict),
  T.Object(
    { action: T.Literal('pack'), commandId: id, workId: id, version, checked: T.Boolean() },
    strict,
  ),
  T.Object({ action: T.Literal('packOrder'), commandId: id, orderId: id, version }, strict),
  T.Object(
    { action: T.Literal('board'), station: T.Optional(code), acrossOrders: T.Optional(T.Boolean()) },
    strict,
  ),
  T.Object(
    {
      action: T.Literal('work'),
      commandId: id,
      workId: id,
      version,
      step: T.Union([
        T.Literal('start'),
        T.Literal('complete'),
        T.Literal('recall'),
        T.Literal('ack'),
        T.Literal('continue'),
        T.Literal('stop'),
        T.Literal('remake'),
      ]),
      reason: T.Optional(text),
    },
    strict,
  ),
  T.Object({ action: T.Literal('jobs') }, strict),
  T.Object({ action: T.Literal('testPrint'), commandId: id, printer: code }, strict),
  T.Object(
    {
      action: T.Literal('print'),
      commandId: id,
      jobId: id,
      version,
      step: T.Union([
        T.Literal('verify'),
        T.Literal('resolve'),
        T.Literal('reroute'),
        T.Literal('copy'),
        T.Literal('issue'),
      ]),
      printer: T.Optional(code),
      reason: text,
    },
    strict,
  ),
  T.Object({ action: T.Literal('config') }, strict),
  T.Object({ action: T.Literal('preview'), config }, strict),
  T.Object({ action: T.Literal('publish'), version, config, commandId: id }, strict),
  T.Object(
    {
      action: T.Literal('scope'),
      station: T.String({ minLength: 1, maxLength: 48, pattern: '^\\S+$' }),
    },
    strict,
  ),
  T.Object({ action: T.Literal('legacy') }, strict),
  T.Object(
    {
      action: T.Literal('review'),
      commandId: id,
      taskId: id,
      reason: T.String({ minLength: 1, maxLength: 160, pattern: '\\S' }),
    },
    strict,
  ),
])
export type KitchenRequest = Static<typeof request>
export function validKitchenRequest(input: unknown): input is KitchenRequest {
  return Value.Check(request, input)
}
export type LegacyTask = {
  taskId: string
  orderId: string
  portionId: string
  created: string
  tableId: string | null
  pickup: number | null
  code: string
  status: 'unsent' | 'sent' | 'cancelled'
  reviewedAt: number | null
  reviewer: string | null
  reason: string | null
}
export type KitchenProgressItem = {
  id: string
  portionId: string
  portionNo: number
  batchNo: number
  station: string
  zh: string
  en: string
  spec: string
  note: string
  choices: string[]
  progress: 'pending' | 'unknown' | 'started' | 'completed' | 'stopped'
  notice: 'change' | 'void' | null
  active: boolean
  fired: string
}
export type KitchenProgressTicket = {
  kind: 'change' | 'void'
  portionNo: number
  batchNo: number
  zh: string
  en: string
  choices: string[]
  created: string
}
export type KitchenProgressOrder = {
  orderId: string
  tableId: string | null
  pickup: number | null
  mode: 'table' | 'toGo' | 'eatIn' | null
  source: 'phone' | 'counter' | null
  due: string | null
  queued: string | null
  zone: string
  paid: boolean
  ready: boolean
  collected: boolean
  when: string
  items: KitchenProgressItem[]
  tickets: KitchenProgressTicket[]
}
