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
