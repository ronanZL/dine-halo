// The operation ID identifies a single charge, tip, void or refund, not the whole payment.
type ChannelReference = {
  operationId: string
  deviceId: string
  currency: string
  amount: number
}
type FinalStatus = 'succeeded' | 'notApplied'
export type ChannelAttempt = ChannelReference & {
  status: 'pending' | FinalStatus
  underReview?: boolean
}
export type ChannelResult =
  | { status: 'timeout' | 'notFound' | 'unavailable' | 'pending' }
  | (ChannelReference & { status: FinalStatus })

// Only apply/release settle a pending operation. Review preserves the previous
// financial state and blocks automatic resolution until a manager reconciles it.
export function decideChannelResult(
  attempt: ChannelAttempt,
  result: ChannelResult,
): 'apply' | 'release' | 'ignore' | 'review' | 'queryOriginal' {
  if (attempt.underReview) return 'review'
  if (result.status !== 'succeeded' && result.status !== 'notApplied') {
    return attempt.status === 'pending' ? 'queryOriginal' : 'ignore'
  }
  if (
    result.operationId !== attempt.operationId ||
    result.deviceId !== attempt.deviceId ||
    result.currency !== attempt.currency ||
    result.amount !== attempt.amount
  ) {
    return 'review'
  }
  if (attempt.status === result.status) return 'ignore'
  if (attempt.status !== 'pending') return 'review'
  return result.status === 'succeeded' ? 'apply' : 'release'
}
