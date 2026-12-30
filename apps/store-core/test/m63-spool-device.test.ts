import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import net from 'node:net'
import { sendTicket, rasterize } from '../src/modules/kitchen/device.ts'
import type { TicketBody } from '../src/modules/kitchen/jobs.ts'
const target = {
  id: 'fake',
  kind: 'tcp',
  address: '127.0.0.1:9100',
  width: 58,
  language: 'both',
  large: false,
} as const
const body: TicketBody = { title: 'TEST', target, lines: ['test only'] }
afterEach(() => {
  vi.restoreAllMocks()
})
it('P09 rejects invalid addresses before any render, queue or network submission', async () => {
  for (const bad of [
    { ...target, address: '192.168.1.1:22' },
    { ...target, kind: 'windows' as const, address: 'remote/queue' },
    null,
  ]) {
    expect((await sendTicket({ ...body, target: bad })).outcome).toBe('unsent')
  }
})
it.runIf(process.platform === 'win32')(
  'P09 rasterizes long bilingual text for ESC/POS without opening a device',
  async () => {
    const rendered = await rasterize(['蛋花汤 Egg Drop', '第一行', '第二行'], 384, false)
    expect([...rendered.subarray(0, 10)]).toEqual([27, 64, 29, 118, 48, 0, 48, 0, 84, 0])
    expect(rendered.length).toBeGreaterThan(48 * 84)
    expect(rendered.subarray(10, -7).some((x) => x !== 0)).toBe(true)
  },
  15000,
)
it.each(['unsent', 'unknown', 'submitted'] as const)(
  'P10 simulated TCP captures %s evidence without printing',
  async (evidence) => {
    const fake = Object.assign(new EventEmitter(), {
      end: vi.fn(() => queueMicrotask(() => fake.emit(evidence === 'unknown' ? 'error' : 'finish'))),
      destroy: vi.fn(),
    })
    vi.spyOn(net, 'createConnection').mockImplementation(() => {
      queueMicrotask(() => fake.emit(evidence === 'unsent' ? 'error' : 'connect'))
      return fake as unknown as net.Socket
    })
    expect((await sendTicket(body)).outcome).toBe(evidence)
    expect(fake.end).toHaveBeenCalledTimes(evidence === 'unsent' ? 0 : 1)
    expect(fake.destroy).toHaveBeenCalledOnce()
  },
)
