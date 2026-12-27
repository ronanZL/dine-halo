import { expect, it } from 'vitest'
import { start, base, state, ok, fail, add, send, sql, restart } from './harness.ts'

it('11: rejects sent edits and returns without reasons', async () => {
  const ref = await start()
  const portionId = (await ok(add(ref, ['hot', 'fried']))).portionId!
  await ok(send({ ...ref, version: 2 }, portionId))
  const before = await state()
  const sent = { ...ref, version: 3 }
  await fail(
    { ...base(), ...sent, kind: 'editPortion', portionId, seatNo: null, choices: ['hot', 'white'] },
    'REASON_REQUIRED',
  )
  await fail({ ...base(), ...sent, kind: 'cancelPortion', portionId }, 'REASON_REQUIRED')
  const after = await state()
  expect(after.orders).toEqual(before.orders)
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  expect(after.audit.filter((a) => a.outcome === 'failure')).toHaveLength(2)
})

it('7: fails after a kitchen write and before commit, then replays only the successful retry', async () => {
  const ref = await start()
  const portionId = (await ok(add(ref))).portionId!
  const cmd = send({ ...ref, version: 2 }, portionId)
  const before = await state()
  sql(`CREATE TRIGGER after_task BEFORE INSERT ON audit
    WHEN NEW.outcome='success' AND EXISTS (SELECT 1 FROM tasks WHERE command_id=NEW.command_id)
    BEGIN SELECT RAISE(ABORT,'after kitchen write'); END`)
  await fail(cmd, 'INTERNAL')
  await restart()
  const after = await state()
  expect(after.tasks).toEqual([])
  expect(after.stock).toEqual(before.stock)
  expect(after.orders).toEqual(before.orders)
  expect(after.audit.filter((a) => a.commandId === cmd.commandId)).toMatchObject([
    { outcome: 'failure' },
  ])
  sql('DROP TRIGGER after_task')
  const sent = await ok(cmd)
  expect(await ok(cmd)).toEqual(sent)
  expect((await state()).tasks).toMatchObject([{ portionId }])
})
