import type { ErrorCode, Shortage } from '@dinehalo/contracts'
export class Rejected extends Error {
  readonly code: ErrorCode
  readonly shortage: Shortage | undefined
  readonly kitchen: string | undefined
  constructor(code: ErrorCode, shortage?: Shortage, kitchen?: string) {
    super(code)
    this.code = code
    this.shortage = shortage
    this.kitchen = kitchen
  }
}
export function requireRule(condition: unknown, code: ErrorCode): asserts condition {
  if (!condition) throw new Rejected(code)
}
