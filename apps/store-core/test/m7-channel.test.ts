import { describe, expect, it } from 'vitest'
import { decideChannelResult } from '../src/modules/billing/m7-channel.ts'

const attempt = {
  operationId: 'op-1',
  deviceId: 'device-1',
  currency: 'USD',
  amount: 740,
  status: 'pending',
} as const
const success = { ...attempt, status: 'succeeded' } as const
const declined = { ...attempt, status: 'notApplied' } as const

describe('M7 channel reconciliation', () => {
  it('F01/F03 applies a confirmed result once, even with late notifications', () => {
    expect(decideChannelResult(attempt, success)).toBe('apply')
    expect(decideChannelResult(success, success)).toBe('ignore')
    expect(decideChannelResult(success, { status: 'timeout' })).toBe('ignore')
  })

  it('F02/F06 keeps the device and amount reserved until definitive evidence arrives', () => {
    for (const status of ['timeout', 'notFound', 'unavailable', 'pending'] as const) {
      expect(decideChannelResult(attempt, { status })).toBe('queryOriginal')
    }
    expect(decideChannelResult(attempt, declined)).toBe('release')
    expect(decideChannelResult(declined, declined)).toBe('ignore')
  })

  it.each([{ operationId: 'op-2' }, { deviceId: 'device-2' }, { amount: 741 }, { currency: 'CAD' }])(
    'F04 quarantines mismatched receipts before applying, releasing or deduplicating %o',
    (change) => {
      expect(decideChannelResult(attempt, { ...success, ...change })).toBe('review')
      expect(decideChannelResult(attempt, { ...declined, ...change })).toBe('review')
      expect(decideChannelResult(success, { ...success, ...change })).toBe('review')
    },
  )

  it('F04 retains the first result and keeps conflicts under review', () => {
    expect(decideChannelResult(success, declined)).toBe('review')
    expect(decideChannelResult(declined, success)).toBe('review')
    expect(decideChannelResult({ ...attempt, underReview: true }, success)).toBe('review')
  })
})
