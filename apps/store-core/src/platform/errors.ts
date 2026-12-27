import type { ErrorCode, Shortage } from '@dinehalo/contracts'
export class Rejected extends Error {
  readonly code: ErrorCode
  readonly shortage: Shortage | undefined
  constructor(code: ErrorCode, shortage?: Shortage) {
    super(code)
    this.code = code
    this.shortage = shortage
  }
}
export function requireRule(condition: unknown, code: ErrorCode): asserts condition {
  if (!condition) throw new Rejected(code)
}
