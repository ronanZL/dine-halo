import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { IdentityInput, IdentityResult } from '@dinehalo/contracts'
import { expect, it } from 'vitest'
import { initialize } from '../src/platform/database.ts'
import { initializeIdentity, prepareSessionLookup } from '../src/modules/sessions/index.ts'

function valid(reply: IdentityResult) {
  if (!reply.ok) throw Error(reply.error)
  return reply
}

it('A03–A05 restricts staff data, revokes sessions after station changes and preserves replay', async () => {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const path = mkdtempSync(root + 'm6-staff-') + '/store.sqlite'
  const db = await initialize(path)
  try {
    const identity = await initializeIdentity(db, path)
    const lookup = await prepareSessionLookup(db, path)
    const terminal = () => {
      let device = '',
        token = ''
      return {
        async run(input: IdentityInput, commandId: string = randomUUID()) {
          const reply = await identity({ kind: 'identity', input, device, token, commandId })
          device = reply.secret ?? device
          if (reply.result.ok) token = reply.result.token ?? token
          return reply.result
        },
        session: () => db.transaction().execute((tx) => lookup(tx, device, token, Date.now())),
      }
    }
    const main = terminal()
    const screen = terminal()
    const owner = '0358',
      pin = '4582'
    const status = { v: 1, action: 'status' } as const
    const login = { v: 1, action: 'login', pin } as const
    const admin = { v: 1, name: 'Lee', adminPin: owner, reason: 'assignment' } as const
    valid(await main.run({ v: 1, action: 'setup', name: 'Owner', newPin: owner, confirm: owner }))
    valid(await main.run({ ...login, pin: owner }))
    const code = valid(await main.run({ v: 1, action: 'issuePair', name: 'KDS' })).pairCode!
    valid(await screen.run({ v: 1, action: 'pair', code }))
    const stations = ['汤档', 'wok']
    valid(
      await main.run({
        ...admin,
        action: 'create',
        role: 'kitchen',
        stations,
        temporary: false,
        newPin: pin,
        confirm: pin,
      }),
    )
    const staff = valid(await main.run(status)).employees!.find((e) => e.name === 'Lee')!
    expect(staff.stations).toEqual(stations)
    expect(valid(await screen.run(login)).session).toMatchObject({ role: 'kitchen', stations })
    async function restricted() {
      const info = valid(await screen.run(status))
      for (const key of ['employees', 'devices', 'audit', 'securityAlert', 'pendingPair'])
        expect(info).not.toHaveProperty(key)
      expect(await screen.run({ v: 1, action: 'issuePair', name: 'Counter' })).toMatchObject({
        error: 'FORBIDDEN',
      })
      expect(await screen.run({ ...admin, action: 'forceLogout', employeeId: staff.id })).toMatchObject({
        error: 'FORBIDDEN',
      })
    }
    await restricted()
    const change = {
      ...admin,
      action: 'update',
      employeeId: staff.id,
      role: 'kitchen',
      stations: ['wok'],
    } as const
    const id = randomUUID()
    valid(await main.run({ ...change, stations: ['wok'] }, id))
    expect(await screen.session()).toBeUndefined()
    expect(await screen.run(status)).toMatchObject({ error: 'UNAUTHENTICATED' })
    expect(valid(await screen.run(login)).session?.stations).toEqual(['wok'])
    valid(await main.run({ ...change, stations: ['wok'] }, id))
    expect(await main.run({ ...change, stations }, id)).toMatchObject({ error: 'CONFLICT' })
    expect((await screen.session())?.actor.stations).toBe('["wok"]')
    const updates = valid(await main.run(status)).audit!.filter(
      (e) => e.action === 'update' && e.success,
    )
    expect(updates).toHaveLength(1)
    expect(JSON.parse(updates[0]!.detail)).toMatchObject({
      before: { stations },
      after: { stations: ['wok'] },
    })
    valid(await main.run({ ...admin, action: 'update', employeeId: staff.id, role: 'expo' }))
    expect(await screen.session()).toBeUndefined()
    const expo = valid(await screen.run(login)).session
    expect(expo?.role).toBe('expo')
    expect(expo).not.toHaveProperty('stations')
    expect((await screen.session())?.actor.stations).toBe('[]')
    await restricted()
    const deviceId = expo!.deviceId
    valid(await main.run({ v: 1, action: 'revokeDevice', deviceId, adminPin: owner, reason: 'retired' }))
    expect(await screen.session()).toBeUndefined()
    expect(await screen.run(status)).toMatchObject({ error: 'UNPAIRED' })
  } finally {
    await db.destroy()
  }
})
