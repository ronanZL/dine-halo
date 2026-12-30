import { it, expect, vi } from 'vitest'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { IdentityInput } from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import { initializeIdentity, prepareSessionLookup } from '../src/modules/sessions/index.ts'

const day = 86400000
const year = 365 * day
const start = Date.parse('2026-01-01T04:59:00Z')
const pin = '0358'
const login = { v: 1, action: 'login', pin } as const
const status = { v: 1, action: 'status' } as const
async function fixture() {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const path = mkdtempSync(root + 'renew-') + '/store.sqlite'
  const db = await initialize(path)
  const identity = await initializeIdentity(db, path)
  const lookup = await prepareSessionLookup(db, path)
  function request(input: IdentityInput, device = '', token = '') {
    return identity({ kind: 'identity', input, device, token, commandId: randomUUID() })
  }
  const setup = await request({ v: 1, action: 'setup', name: 'Owner', newPin: pin, confirm: pin })
  const main = setup.secret!
  return { db, request, main, lookup }
}

it('D03 renews once per store date on authenticated use, including across the original yearly boundary', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const { db, request, main } = await fixture()
  try {
    const signed = await request(login, main)
    if (!signed.result.ok) throw Error('login')
    const token = signed.result.token!
    const issue = await request({ v: 1, action: 'issuePair', name: 'Counter' }, main, token)
    if (!issue.result.ok) throw Error('issue')
    const other = (await request({ v: 1, action: 'pair', code: issue.result.pairCode! })).secret!
    const midnight = start + 60000
    vi.setSystemTime(midnight)
    expect((await request(status, other)).secret).toBeUndefined()
    expect((await request({ ...login, pin: '0000' }, other)).secret).toBeUndefined()
    const check = await request(status, main, token)
    expect(check.secret === main).toBe(true)
    if (!check.result.ok) throw Error('status')
    expect(check.result.session?.expiresAt).toBe(signed.result.session?.expiresAt)
    expect(check.result.devices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ station: 'main', pairingExpiresAt: midnight + year }),
        expect.objectContaining({ station: 'secondary', pairingExpiresAt: start + year }),
      ]),
    )
    expect((await request({ v: 1, action: 'touch' }, main, token)).secret).toBeUndefined()
    expect((await request(login, other)).secret === other).toBe(true)
    vi.setSystemTime(midnight + day)
    expect((await request(login, main)).secret === main).toBe(true)
    vi.setSystemTime(start + year + 1)
    for (const cookie of [main, other]) {
      const renewal = await request(login, cookie)
      expect(renewal.result.ok && renewal.secret === cookie).toBe(true)
    }
  } finally {
    vi.useRealTimers()
    await db.destroy()
  }
})

it('D03 enforces expiry at the exact deadline even with a live session and never extends anonymous visits', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const { db, request, main, lookup } = await fixture()
  try {
    vi.setSystemTime(start + year - 1)
    expect((await request(status, main)).result).toMatchObject({ paired: true })
    vi.setSystemTime(start + year)
    expect((await request(status, main)).result).toMatchObject({ paired: false })
    expect((await request(login, main)).result).toMatchObject({ error: 'UNPAIRED' })
    vi.setSystemTime(start)
    const signed = await request(login, main)
    if (!signed.result.ok) throw Error('login')
    const token = signed.result.token!
    await db
      .updateTable('identity_sessions')
      .set({ expires: start + year + day })
      .execute()
    expect(await db.transaction().execute((tx) => lookup(tx, main, token, start + year))).toBeUndefined()
  } finally {
    vi.useRealTimers()
    await db.destroy()
  }
})
it('I04 D02 pairing cooldown has an exact deadline, does not consume a valid code or block employee login', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const { db, request, main } = await fixture()
  try {
    const signed = await request(login, main)
    if (!signed.result.ok) throw Error('login')
    const issued = await request(
      { v: 1, action: 'issuePair', name: 'Counter' },
      main,
      signed.result.token,
    )
    if (!issued.result.ok) throw Error('issue')
    const code = issued.result.pairCode!
    const bad = code === '000000' ? '000001' : '000000'
    const pair = (value: string) => request({ v: 1, action: 'pair', code: value })
    for (let i = 0; i < 5; i++) expect((await pair(bad)).result).toMatchObject({ error: 'FORBIDDEN' })
    expect((await pair(code)).result).toMatchObject({ error: 'BLOCKED' })
    expect((await request(login, main)).result.ok).toBe(true)
    vi.setSystemTime(start + 29999)
    expect((await pair(code)).result).toMatchObject({ error: 'BLOCKED' })
    vi.setSystemTime(start + 30000)
    expect((await pair(code)).result).toMatchObject({ paired: true })
    expect((await pair(code)).result).toMatchObject({ error: 'FORBIDDEN' })
  } finally {
    vi.useRealTimers()
    await db.destroy()
  }
})

it('I05 I06 status never extends idle access, authenticated touch renews once and exact expiry cannot revive', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  const { db, request, main, lookup } = await fixture()
  try {
    const signed = await request(login, main)
    if (!signed.result.ok) throw Error('login')
    const token = signed.result.token!
    const touch = { v: 1, action: 'touch' } as const
    const expiry = start + 300000
    expect(signed.result.session?.expiresAt).toBe(expiry)
    vi.setSystemTime(expiry - 1)
    expect((await request(status, main, token)).result).toMatchObject({ session: { expiresAt: expiry } })
    const renewed = expiry - 1 + 300000
    expect((await request(touch, main, token)).result).toMatchObject({ session: { expiresAt: renewed } })
    vi.setSystemTime(renewed - 1)
    expect(await db.transaction().execute((tx) => lookup(tx, main, token, Date.now()))).toBeDefined()
    vi.setSystemTime(renewed)
    expect(await db.transaction().execute((tx) => lookup(tx, main, token, Date.now()))).toBeUndefined()
    for (const action of [touch, status])
      expect((await request(action, main, token)).result).toMatchObject({ error: 'UNAUTHENTICATED' })
    expect((await request(status, main)).result).toMatchObject({ paired: true })
  } finally {
    vi.useRealTimers()
    await db.destroy()
  }
})
