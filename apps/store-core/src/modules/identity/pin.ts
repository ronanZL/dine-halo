import { randomInt } from 'node:crypto'

import type { PinLength } from '@dinehalo/contracts'
type IsUnavailable = (candidate: string) => boolean

// Callers check both active credentials and unexpired reservations in the same store.
export function checkNewPin(
  pin: string,
  confirmation: string,
  length: PinLength,
  isUnavailable: IsUnavailable,
): 'invalid' | 'mismatch' | 'unavailable' | 'ok' {
  if (pin.length !== length || /[^0-9]/.test(pin)) return 'invalid'
  const digits = [...pin].map(Number)
  if ([-1, 0, 1].some((step) => digits.every((n, i) => !i || n - digits[i - 1]! === step))) {
    return 'invalid'
  }
  if (pin !== confirmation) return 'mismatch'
  return isUnavailable(pin) ? 'unavailable' : 'ok'
}

export function pinReservedUntil(disabledAtMs: number): number {
  return disabledAtMs + 90 * 86_400_000
}

export function generateTemporaryPin(length: PinLength, isUnavailable: IsUnavailable): string | null {
  // Bound work in the Store Core worker even when no usable PIN remains.
  for (let i = 0; i < 64; i++) {
    const pin = String(randomInt(10 ** length)).padStart(length, '0')
    if (checkNewPin(pin, pin, length, isUnavailable) === 'ok') return pin
  }
  return null
}

type AttemptCounter = { readonly failures: number; readonly blockedUntilMs: number }
export type PinLimits = { readonly login: AttemptCounter; readonly approval: AttemptCounter }

function clearCounter(): AttemptCounter {
  return { failures: 0, blockedUntilMs: 0 }
}

export function emptyPinLimits(): PinLimits {
  return { login: clearCounter(), approval: clearCounter() }
}

function delayMs(failures: number): number {
  if (failures >= 15) return 600_000
  if (failures === 10) return 120_000
  if (failures === 5) return 30_000
  return 0
}

// Read and persist one pair of counters per paired terminal, including on failed attempts.
export function verifyWithLimit(
  limits: PinLimits,
  purpose: keyof PinLimits,
  nowMs: number,
  verify: () => boolean,
): { status: 'blocked' | 'invalid' | 'ok'; retryAfterMs: number; limits: PinLimits } {
  const counter = limits[purpose]
  if (nowMs < counter.blockedUntilMs) {
    return { status: 'blocked', retryAfterMs: counter.blockedUntilMs - nowMs, limits }
  }
  if (verify()) {
    return { status: 'ok', retryAfterMs: 0, limits: { ...limits, [purpose]: clearCounter() } }
  }
  const failures = counter.failures + 1
  const retryAfterMs = delayMs(failures)
  return {
    status: 'invalid',
    retryAfterMs,
    limits: { ...limits, [purpose]: { failures, blockedUntilMs: nowMs + retryAfterMs } },
  }
}
