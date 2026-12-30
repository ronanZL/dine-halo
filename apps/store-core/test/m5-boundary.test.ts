import { expect, it } from 'vitest'
import { app, open, state } from './harness.ts'
import { Socket } from 'node:net'

it('D01: restricts the M4 demo to loopback even when HTTP callers supply a demo identity', async () => {
  const before = await state()
  const socket = Object.defineProperty(new Socket(), 'remoteAddress', { value: '192.0.2.7' })
  await expect(app.injectWS('/api/events', { socket })).rejects.toThrow('403')
  const remote = {
    remoteAddress: '192.0.2.7',
    headers: { 'x-forwarded-for': '127.0.0.1' },
  }
  for (const url of ['/api/state', '/api/settings/history', '/api/events']) {
    const response = await app.inject({ ...remote, method: 'GET', url })
    expect.soft(response.statusCode, url).toBe(403)
  }
  for (const [url, payload] of [
    ['/api/contact', { action: 'search', terminal: 'POS-01', phone: '2125550100' }],
    ['/api/commands', { ...open(), actor: 'Demo Chen' }],
  ] as const) {
    const response = await app.inject({ ...remote, method: 'POST', url, payload })
    expect.soft(response.statusCode, url).toBe(403)
  }
  expect((await state()).days).toEqual(before.days)
})
