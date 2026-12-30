import { describe, expect, it } from 'vitest'
import {
  checkNewPin,
  emptyPinLimits,
  generateTemporaryPin,
  pinReservedUntil,
  verifyWithLimit,
} from '../src/modules/identity/index.ts'

describe('I04 · PIN enrollment and reservation', () => {
  const available = () => false

  it('preserves leading zeros and requires matching digits at the store length', () => {
    expect(checkNewPin('0427', '0427', 4, available)).toBe('ok')
    expect(checkNewPin('000431', '000431', 6, available)).toBe('ok')
    expect(checkNewPin('0427', '0428', 4, available)).toBe('mismatch')
    for (const input of ['427', '000431', '04 7', '０４２７', '0427\n']) {
      expect(checkNewPin(input, input, 4, available)).toBe('invalid')
    }
    expect(checkNewPin('0427', '0427', 6, available)).toBe('invalid')
  })

  it('rejects repeated and consecutive digits in both directions', () => {
    for (const input of ['0000', '1111', '0123', '9876', '4321', '333333', '123456', '765432']) {
      expect(checkNewPin(input, input, input.length === 4 ? 4 : 6, available)).toBe('invalid')
    }
  })

  it('does not disclose whether a PIN is active or reserved until exactly 90 days', () => {
    const disabledAt = Date.UTC(2026, 11, 29)
    const expires = Date.UTC(2027, 2, 29)
    expect(pinReservedUntil(disabledAt)).toBe(expires)
    let now = expires - 1
    const taken = (pin: string) => pin === '7034' || now < pinReservedUntil(disabledAt)
    expect(checkNewPin('7034', '7034', 4, taken)).toBe('unavailable')
    expect(checkNewPin('0427', '0427', 4, taken)).toBe('unavailable')
    now++
    expect(checkNewPin('0427', '0427', 4, taken)).toBe('ok')
  })

  it.each([4, 6] as const)('issues a valid %i-digit temporary PIN or fails closed', (length) => {
    let attempts = 0
    const pin = generateTemporaryPin(length, () => ++attempts === 1)
    expect(attempts).toBe(2)
    expect(pin && checkNewPin(pin, pin, length, available)).toBe('ok')
    expect(generateTemporaryPin(length, () => true)).toBeNull()
  })
})

describe('I04 · terminal PIN limits', () => {
  it('enforces each delay before checking credentials and keeps the count across restarts', () => {
    let now = 1_000
    let state = emptyPinLimits()
    for (let failure = 1; failure <= 16; failure++) {
      const result = verifyWithLimit(state, 'login', now, () => false)
      state = result.limits
      expect(result.status).toBe('invalid')
      const wait = failure >= 15 ? 600_000 : failure === 10 ? 120_000 : failure === 5 ? 30_000 : 0
      expect(result.retryAfterMs).toBe(wait)
      if (!wait) continue
      state = JSON.parse(JSON.stringify(state))
      const blocked = verifyWithLimit(state, 'login', now + wait - 1, () => {
        throw new Error('must not validate during cooldown')
      })
      expect(blocked).toEqual({ status: 'blocked', retryAfterMs: 1, limits: state })
      now += wait
    }
    expect(verifyWithLimit(state, 'login', now, () => true).limits).toEqual(emptyPinLimits())
  })

  it('isolates terminals and purposes and resets only the successful counter', () => {
    const original = emptyPinLimits()
    let a = verifyWithLimit(original, 'login', 1, () => false).limits
    for (let i = 0; i < 5; i++) a = verifyWithLimit(a, 'approval', 2, () => false).limits
    expect(verifyWithLimit(original, 'approval', 3, () => true).status).toBe('ok')
    const login = verifyWithLimit(a, 'login', 3, () => true)
    expect(login.limits.login).toEqual(original.login)
    expect(verifyWithLimit(login.limits, 'approval', 4, () => true).status).toBe('blocked')
  })
})
