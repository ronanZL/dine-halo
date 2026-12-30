import { expect, it } from 'vitest'
import { add, app, ok, restart, send, start, state } from './harness.ts'

it('A05 demo send replays one simulated task and cannot reach kitchen administration', async () => {
  const ref = await start()
  const { portionId } = await ok(add(ref))
  const batch = send({ ...ref, version: 2 }, portionId!)
  const receipt = await ok(batch)
  await restart()
  expect(await ok(batch)).toEqual(receipt)
  expect((await state()).tasks).toMatchObject([{ portionId, status: 'pending' }])
  expect(
    (await app.inject({ method: 'POST', url: '/api/kitchen', payload: { action: 'legacy' } }))
      .statusCode,
  ).toBe(404)
})
