import type { ErrorCode } from '@dinehalo/contracts'
export class Rejected extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode) {
    super(code)
    this.code = code
  }
}
export function requireRule(condition: unknown, code: ErrorCode): asserts condition {
  if (!condition) throw new Rejected(code)
}
