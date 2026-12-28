declare const brand: unique symbol
type Brand<T, Name extends string> = T & { readonly [brand]: Name }
export type StoreId = Brand<string, 'Store'>
export type TableId = Brand<string, 'Table'>
export type DiningSessionId = Brand<string, 'DiningSession'>
export type OrderId = Brand<string, 'Order'>
export type OrderItemId = Brand<string, 'OrderItem'>
export type PortionId = Brand<string, 'Portion'>
export type CheckId = Brand<string, 'Check'>
export type PaymentId = Brand<string, 'Payment'>
export type BusinessDayId = Brand<string, 'BusinessDay'>
export type TaskId = Brand<string, 'Task'>
export type BusinessDate = Brand<string, 'BusinessDate'>
export type Currency = 'USD'
export type Cents = Brand<number, 'Cents'>
export type Money = { currency: Currency; cents: Cents }
export type Quantity = Brand<number, 'Quantity'>
export type Version = Brand<number, 'Version'>
export function cents(n: number): Cents {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Invalid cents')
  return n as Cents
}
export function quantity(n: number): Quantity {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Invalid count')
  return n as Quantity
}
export function businessDate(now: Date, timeZone: string, cutoffHour: number): BusinessDate {
  if (!Number.isInteger(cutoffHour) || cutoffHour < 0 || cutoffHour > 23)
    throw new RangeError('Invalid cutoff')
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now)
  const field = (name: string) => Number(parts.find((p) => p.type === name)?.value)
  // Shift the calendar date, never subtract a fixed duration across DST.
  const date = Date.UTC(
    field('year'),
    field('month') - 1,
    field('day') - Number(field('hour') < cutoffHour),
  )
  return new Date(date).toISOString().slice(0, 10) as BusinessDate
}

// A wall-clock minute in the store, independent of the terminal's time zone.
export function localMinute(date: Date, zone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const read = (key: string) => parts.find((p) => p.type === key)!.value
  return (
    read('year') + '-' + read('month') + '-' + read('day') + 'T' + read('hour') + ':' + read('minute')
  )
}
export function resolveMinute(value: string, zone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null
  const wall = Date.parse(value + ':00Z')
  if (!Number.isFinite(wall)) return null
  // Try offsets on either side of a time change. Gaps have no match, folds have two.
  const offsets = new Set(
    [-86400000, 0, 86400000].map((delta) => {
      const t = wall + delta
      return Date.parse(localMinute(new Date(t), zone) + ':00Z') - t
    }),
  )
  const matches = [...offsets]
    .map((offset) => new Date(wall - offset))
    .filter((d) => localMinute(d, zone) === value)
  return matches.length === 1 ? matches[0]! : null
}
