import { beforeEach, afterEach, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import type { ApprovalMode, Command, State, Result, ErrorCode } from '@dinehalo/contracts'
import { createServer } from '../src/server.ts'

let app: Awaited<ReturnType<typeof createServer>>
let file: string
const dir = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
beforeEach(async () => {
  mkdirSync(dir, { recursive: true })
  file = mkdtempSync(dir + 'api-') + '/test.sqlite'
  app = await createServer({ dbPath: file })
})
afterEach(async () => {
  await app.close()
})
const base = () => ({ commandId: randomUUID(), terminal: 'POS-01' })
const post = async (payload: Command) =>
  (await app.inject({ method: 'POST', url: '/api/commands', payload })).json<Result>()
const state = async () => (await app.inject('/api/state')).json<State>()
async function ok(c: Command) {
  const r = await post(c)
  if (!r.ok) throw Error(r.error.code)
  return r.result
}
async function fail(c: Command, code: ErrorCode) {
  expect(await post(c)).toMatchObject({ ok: false, error: { code, requestId: expect.any(String) } })
}
const open = () => ({ ...base(), kind: 'openDay' }) as const
const seat = (dayId: string) => ({ ...base(), kind: 'seat', guests: 2, dayId, tableId: 'A03' }) as const
export async function autoClear() {
  await ok({ ...base(), kind: 'clearMode', mode: 'auto', version: (await state()).dining!.version })
}
async function start() {
  const dayId = (await ok(open())).entityId
  const orderId = (await ok(seat(dayId))).entityId
  return { dayId, orderId, version: 1 }
}
type Ref = Awaited<ReturnType<typeof start>>
const add = (ref: Ref, choices = ['egg', 'white']) => ({
  ...base(),
  ...ref,
  kind: 'add' as const,
  code: 'C12',
  revision: 1,
  choices,
})
const send = (ref: Ref, ...portionIds: string[]) => ({
  ...base(),
  ...ref,
  kind: 'send' as const,
  portionIds,
})
const close = (dayId: string) => ({ ...base(), dayId, kind: 'closeDay' as const })
function sql(script: string) {
  const connection = new Database(file)
  try {
    connection.exec(script)
  } finally {
    connection.close()
  }
}

// Switch only this test to a fresh database built with an earlier schema.
export async function useFixture<T>(build: (path: string) => Promise<T>) {
  const path = file + '.legacy'
  const baseline = await build(path)
  await app.close()
  file = path
  app = await createServer({ dbPath: file })
  return baseline
}

async function restart(whileStopped?: () => void, approvalMode: ApprovalMode = 'relaxed') {
  await app.close()
  whileStopped?.()
  app = await createServer({ dbPath: file, approvalMode })
}
export { app, file, base, post, state, ok, fail, open, seat, start, add, send, close, sql, restart }
export type { Ref }
