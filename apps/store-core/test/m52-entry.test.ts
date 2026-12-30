import { it, expect } from 'vitest'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from '../src/server.ts'
import { storeNetwork } from '../src/config.ts'

it('D08 · LAN requires a trusted IP and both certificate files, never falls back to HTTP', () => {
  expect(storeNetwork('store', undefined, 4511, '.')).toEqual({ host: '127.0.0.1' })
  for (const host of ['0.0.0.0', '203.0.113.10', 'http://localhost', '192.168.2.256']) {
    expect(() => storeNetwork('store', host, 4511, '.')).toThrow(/Invalid/)
  }
  expect(() => storeNetwork('dev', '192.168.2.2', 4511, '.')).toThrow(/Invalid/)
  expect(() => storeNetwork('store', '192.168.2.2', 4511, '.local/test/no-cert')).toThrow(/ENOENT/)
})

it('D01 D08 · the store accepts only same-origin current clients with a bound device and session', async () => {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const app = await createServer({ dbPath: mkdtempSync(root + 'entry-') + '/store.sqlite', store: true })
  try {
    const headers = { 'x-store-version': '1' }
    expect((await app.inject({ url: '/api/state', headers })).statusCode).toBe(401)
    expect(
      (await app.inject({ url: '/api/state', headers: { ...headers, origin: 'https://wrong.invalid' } }))
        .statusCode,
    ).toBe(403)
    expect(
      (await app.inject({ url: '/api/state', headers: { ...headers, 'x-store-version': '0' } }))
        .statusCode,
    ).toBe(409)
    const setup = await app.inject({
      url: '/api/identity',
      method: 'POST',
      payload: { v: 1, action: 'setup', name: 'Pine', newPin: '0582', confirm: '0582' },
    })
    const cookie = setup.cookies[0]!.name + '=' + setup.cookies[0]!.value
    expect(setup.cookies[0]?.path).toBe('/api')
    const login = await app.inject({
      url: '/api/identity',
      method: 'POST',
      headers: { cookie },
      payload: { v: 1, action: 'login', pin: '0582' },
    })
    const signed = { ...headers, cookie, authorization: 'Bearer ' + login.json().token }
    const lookup = (payload: object) =>
      app.inject({ url: '/api/receipt', method: 'POST', headers: signed, payload })
    expect((await lookup({ commandId: 'open1', actor: 'manager' })).statusCode).toBe(400)
    expect((await lookup({ commandId: 'open1' })).json()).toEqual({ ok: true, status: 'absent' })
    const run = (fields: object) =>
      app.inject({
        url: '/api/commands',
        method: 'POST',
        headers: signed,
        payload: { kind: 'openDay', commandId: 'open1', ...fields },
      })
    expect((await run({ actor: 'Demo Chen' })).statusCode).toBe(403)
    const opened = (await run({})).json()
    expect(opened.ok).toBe(true)
    const input = { kind: 'openDay', commandId: 'open1' }
    expect((await lookup({ commandId: 'open1', input })).json().result).toEqual(opened.result)
    expect(
      (
        await lookup({
          commandId: 'open1',
          input: { kind: 'closeDay', dayId: 'fake', commandId: 'open1' },
        })
      ).statusCode,
    ).toBe(409)
    expect((await lookup({ commandId: 'open1' })).json()).toEqual({
      ok: true,
      status: 'committed',
      result: opened.result,
      actor: login.json().session.employeeId,
      terminal: 'POS-' + login.json().session.deviceId,
    })
    expect((await app.inject({ url: '/api/state', headers: signed })).json().days).toHaveLength(1)
  } finally {
    await app.close()
  }
})
