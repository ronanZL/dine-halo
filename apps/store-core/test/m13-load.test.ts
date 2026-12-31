import { mkdirSync, writeFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { app, state, post, open, ok, seat, sql, add, restart, send } from './harness.ts'
it.each([2, 5, 10])(
  'M13-05 %i stations × 100 mixed requests',
  async (count) => {
    sql("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
    const day = (await ok(open())).entityId
    const commands = Array.from({ length: count }, (_, i) => ({
      ...seat(day),
      terminal: 'POS-' + String(i + 1).padStart(2, '0'),
    }))
    const results = await Promise.all(commands.map((c) => post(c)))
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    const winner = results.findIndex((r) => r.ok)
    const orderId = (await ok(commands[winner]!)).entityId
    const addOne = add({ dayId: day, orderId, version: 1 })
    const added = await ok(addOne)
    const other = (await ok({ ...seat(day), tableId: 'A01' })).entityId
    const second = await ok(add({ dayId: day, orderId: other, version: 1 }))
    const race = await Promise.all([
      post(send({ dayId: day, orderId, version: 2 }, added.portionId!)),
      post(send({ dayId: day, orderId: other, version: 2 }, second.portionId!)),
    ])
    expect(race.filter((r) => r.ok)).toHaveLength(1)
    expect((await state()).stock.find((s) => s.code === 'D12')?.remaining).toBe(0)
    const ms: number[] = []
    let conflicts = 0
    const start = performance.now()
    await Promise.all(
      commands.map(async (c) => {
        for (let j = 0; j < 100; j++) {
          const t = performance.now()
          if (j % 4 === 0) {
            const current = await app.inject('/api/state')
            expect(current.statusCode).toBe(200)
          } else if (j % 4 === 1) {
            expect(await ok(addOne)).toEqual(added)
          } else {
            const r = await post({ ...seat(day), terminal: c.terminal })
            expect(r).toMatchObject({ ok: false, error: { code: 'OCCUPIED' } })
            conflicts++
          }
          ms.push(performance.now() - t)
        }
      }),
    )
    const elapsed = performance.now() - start
    ms.sort((a, b) => a - b)
    mkdirSync('.local/test', { recursive: true })
    writeFileSync(
      '.local/test/m13-' + count + '.json',
      JSON.stringify({
        count,
        total: ms.length,
        conflicts,
        rps: Math.round((ms.length * 1000) / elapsed),
        p50: ms[Math.floor(ms.length * 0.5)],
        p95: ms[Math.floor(ms.length * 0.95)],
        p99: ms[Math.floor(ms.length * 0.99)],
      }),
    )
    expect(conflicts).toBe(count * 50)
    await restart()
    expect(await ok(addOne)).toEqual(added)
    expect((await state()).orders).toHaveLength(2)
  },
  60000,
)
