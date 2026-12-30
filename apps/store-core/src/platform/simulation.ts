import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { Scenario } from '@dinehalo/contracts'
import type { ChannelAttempt, ChannelResult } from '../modules/billing/index.ts'
import type { DB } from './schema.ts'

type Reference = Pick<ChannelAttempt, 'operationId' | 'deviceId' | 'currency' | 'amount'>
type Outcome = 'succeeded' | 'notApplied'
type Fact = Reference & { status: Outcome | 'pending'; hidden: number }

// Only a newly created, dedicated store may opt in. Reject copied databases
// from either environment before running migrations or loading identity keys.
export function checkSimulationPath(path: string, simulation: boolean) {
  if (simulation && (basename(dirname(path)) !== 'm7' || basename(path) !== 'store.sqlite'))
    throw Error('Expected a dedicated m7/store.sqlite')
  if (!existsSync(path)) return
  const file = new Database(path, { readonly: true })
  try {
    const table = file
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='m7_config'")
      .get()
    const marked = table && file.prepare("SELECT 1 FROM m7_config WHERE key='lab' AND value='1'").get()
    if (!!marked !== simulation) throw Error('Payment simulation database mismatch')
  } finally {
    file.close()
  }
}

// This database is the simulated provider, outside Store Core transactions.
// A failed local commit must not erase a successful provider operation.
export function openSimulation(path: string) {
  const file = new Database(path + '.channel.sqlite')
  file.pragma('synchronous=FULL')
  file.exec(`CREATE TABLE IF NOT EXISTS operations (
    operationId TEXT PRIMARY KEY, deviceId TEXT NOT NULL, currency TEXT NOT NULL, amount INTEGER NOT NULL,
    status TEXT NOT NULL, hidden INTEGER NOT NULL
  )`)
  const find = file.prepare<[string], Fact>('SELECT * FROM operations WHERE operationId = ?')
  const record = file.prepare(`INSERT INTO operations VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(operationId) DO NOTHING`)
  const reveal = file.prepare(`UPDATE operations SET status = ?, hidden = 0
    WHERE operationId = ? AND (status = 'pending' OR status = ?)`)
  function query(operationId: string): ChannelResult {
    const fact = find.get(operationId)
    if (!fact || fact.hidden) return { status: 'notFound' }
    if (fact.status === 'pending') return { status: 'pending' }
    return {
      operationId,
      deviceId: fact.deviceId,
      currency: fact.currency,
      amount: fact.amount,
      status: fact.status,
    }
  }
  function send(ref: Reference, scenario: Scenario): ChannelResult {
    const status =
      scenario === 'decline' ? 'notApplied' : scenario === 'timeout' ? 'pending' : 'succeeded'
    const inserted = record.run(
      ref.operationId,
      ref.deviceId,
      ref.currency,
      ref.amount,
      status,
      Number(scenario === 'lost'),
    )
    if (inserted.changes && (scenario === 'late' || scenario === 'timeout' || scenario === 'lost'))
      return { status: 'timeout' }
    return query(ref.operationId)
  }
  return {
    send,
    query,
    // Simulate a late provider response. Never change a definitive outcome.
    resolve: (operationId: string, status: Outcome) =>
      reveal.run(status, operationId, status).changes === 1,
    close() {
      file.close()
    },
  }
}
export type Simulation = ReturnType<typeof openSimulation>
const labs = new WeakMap<DB, Simulation>()
export function labFor(db: DB) {
  return labs.get(db)
}
export async function attachSimulation(db: DB, path: string) {
  await db
    .insertInto('m7_config')
    .values({ key: 'lab', value: '1' })
    .onConflict((oc) => oc.column('key').doNothing())
    .execute()
  const lab = openSimulation(path)
  labs.set(db, lab)
  return lab
}
