import type { Command } from '@dinehalo/contracts'
import { canInitiate } from '../modules/access/index.ts'
import type { prepareSessionLookup } from '../modules/sessions/index.ts'
import type { Tx } from './schema.ts'
import { requireRule } from './errors.ts'

export type SessionLookup = Awaited<ReturnType<typeof prepareSessionLookup>>

// Re-read the session inside the same transaction as the receipt, including on replay.
export function principalFor(lookup: SessionLookup, cookie: string, token: string) {
  return async (tx: Tx, command: Command) => {
    const current = await lookup(tx, cookie, token, Date.now())
    requireRule(
      current &&
        command.actor === current.actor.id &&
        command.terminal === 'POS-' + current.device.id &&
        canInitiate({ role: current.actor.role, active: !!current.actor.active }, command.kind),
      'FORBIDDEN',
    )
    return current
  }
}
