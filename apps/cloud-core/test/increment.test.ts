import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createCloud } from '../src/server.ts'
import { compose, changeset } from '../src/increment.ts'
import { draft } from '../src/menu.ts'
import { initialize } from '../../store-core/src/platform/database.ts'
import { catalog } from '../../store-core/src/modules/menu/index.ts'
import { m9 } from '../../store-core/src/modules/m9/index.ts'
import { testDirectory } from '../../store-core/test/upgrade-fixture.ts'

it('M9.6 preserves optional fields, recognizes zero and rejects ambiguous edits', () => {
  const { menu } = draft('C12,午餐,Lunch,1295,热档,150\nA01,春卷,Roll,495,前台', 'csv')
  const first = menu.products[0]!
  first.soups = ['egg']
  const next = compose(menu, changeset('C12,,,1350,,0', 'csv'), 'merge')
  expect(next.products).toEqual([{ ...first, base: 1350, fried: 0 }, menu.products[1]])
  expect(first.base).toBe(1295)
  for (const products of [
    [{ code: 'C12', id: 'fake' }],
    [{ code: 'new', id: first.id }],
    [{ code: 'C12' }, { code: 'c12' }],
    [{ code: 'Z', archived: true }],
    [{ code: 'C12', bsae: 3 }],
  ]) {
    expect(() => compose(menu, { products }, 'merge')).toThrow()
  }
  const hidden = compose(next, changeset('A01||||||下架', 'mock'), 'merge')
  expect(hidden.products[1]?.archived).toBe(true)
  expect(
    compose(hidden, { products: [{ code: 'A01', archived: false }] }, 'merge').products[1]?.archived,
  ).toBe(false)
})

it.runIf(process.env.DINEHALO_TEST_PG)(
  'M9.6 starts from seven local items, stacks pending releases and applies only on request',
  async () => {
    const { app, provision } = await createCloud(process.env.DINEHALO_TEST_PG!)
    const slug = randomUUID(),
      manager = randomUUID(),
      host = randomUUID()
    const db = await initialize(join(testDirectory(), 'increment.sqlite'))
    try {
      await provision(slug, manager, host)
      vi.stubEnv('DINEHALO_CLOUD_URL', await app.listen({ host: '127.0.0.1', port: 0 }))
        .stubEnv('DINEHALO_CLOUD_STORE', slug)
        .stubEnv('DINEHALO_CLOUD_TOKEN', host)
        .stubEnv('DINEHALO_CLOUD_GENERATION', '1')
      const actor = 'boss'
      await db
        .insertInto('employees')
        .values({ id: actor, role: 'owner', active: 1, name: 'Fiction', temporary: 0, pin: null })
        .execute()
      const station = async (action: string, version?: number) =>
        (
          await m9(db, version ? { action, version } : { action }, {
            actor,
            terminal: 'POS-01',
            role: 'owner',
            requestId: randomUUID(),
          })
        ).body
      const post = async (action: string, payload: object = {}) =>
        (
          await app.inject({
            method: 'POST',
            url: '/api/' + slug + '/' + action,
            headers: { authorization: 'Bearer ' + manager },
            payload,
          })
        ).json()
      const release = {
        approved: true,
        reason: 'Test',
        samples: [],
        base: 0,
        menu: draft('C12,午餐,Lunch,1295,热档\nA01,春卷,Roll,495,前台', 'csv').menu,
      }
      expect((await post('publish', release)).version).toBe(1)
      await station('connect')
      await station('retry')
      const { workspace } = await post('report')
      expect(workspace.menu.products).toHaveLength(7)
      const edit = {
        ...release,
        base: 1,
        mode: 'merge',
        basis: workspace.basis,
        menu: { products: [{ code: 'T01', base: 320 }] },
      }
      expect((await post('publish', { ...edit, basis: 'old' })).error).toBe('STALE_BASIS')
      expect((await post('publish', { ...edit, mode: 'replace' })).error).toBe('REPLACE_REQUIRED')
      expect((await post('preview', edit)).changes).toMatchObject([{ code: 'T01', kind: 'edit' }])
      expect((await post('publish', edit)).version).toBe(2)
      const next = (await post('report')).workspace
      expect(next.menu.products.find((p: { code: string }) => p.code === 'T01').base).toBe(320)
      const changes = changeset('A02,,,,,,下架\nX01,新菜,New,880,热档', 'csv')
      expect(
        (await post('publish', { ...edit, base: 2, basis: next.basis, menu: changes })).version,
      ).toBe(3)
      const read = () => db.transaction().execute(catalog)
      const before = await read()
      expect(before.history).toHaveLength(0)
      await station('status')
      expect(await station('previewMenu', 3)).toMatchObject({
        products: expect.arrayContaining([expect.objectContaining({ code: 'T01', base: 320 })]),
      })
      expect(await station('applyMenu', 3)).toMatchObject({ version: 3 })
      const after = await read()
      expect(after.history[0]?.products).toHaveLength(8)
      expect(after.history[0]?.products.find((p) => p.code === 'A02')?.archived).toBe(true)
      expect(after.pools).toEqual(expect.arrayContaining(before.pools))
      const add = { ...release, base: 3, menu: changeset('X02,菜,Test,200,未配置档口', 'csv') }
      expect((await post('publish', add)).version).toBe(4)
      expect(await station('applyMenu', 4)).toMatchObject({ error: 'KITCHEN_ROUTE' })
      expect((await read()).history).toEqual(after.history)
      expect(
        (
          await post('publish', {
            ...add,
            base: 4,
            menu: { products: [{ code: 'X02', station: '热档' }] },
          })
        ).version,
      ).toBe(5)
      expect(await station('applyMenu', 5)).toMatchObject({ version: 5 })
      expect((await read()).history.at(-1)?.products.find((p) => p.code === 'T01')?.base).toBe(320)
    } finally {
      vi.unstubAllEnvs()
      await db.destroy()
      await app.close()
    }
  },
)
