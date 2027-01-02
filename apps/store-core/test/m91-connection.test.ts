import { sql } from 'kysely'
import { it, expect, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { localCloud } from '../src/config.ts'
import { testDirectory } from './upgrade-fixture.ts'
import { initialize } from '../src/platform/database.ts'
import { m9, stageUpload } from '../src/modules/m9/index.ts'

it('reads only this simulated worktree host key and never mixes explicit settings', () => {
  const file = join(testDirectory(), 'cloud-dev.json')
  const env: NodeJS.ProcessEnv = {}
  expect(localCloud(file, env)).toBe('missing')
  writeFileSync(file, 'bad json')
  expect(localCloud(file, env)).toBe('invalid')
  expect(env).toEqual({})
  writeFileSync(
    file,
    JSON.stringify({ host: '12345678-1234-1234-1234-123456789abc', manager: 'private' }),
  )
  const custom = { DINEHALO_CLOUD_STORE: 'other' }
  expect(localCloud(file, custom)).toBe('explicit')
  expect(custom).toEqual({ DINEHALO_CLOUD_STORE: 'other' })
  expect(localCloud(file, env)).toBe('loaded')
  expect(env).toEqual({
    DINEHALO_CLOUD_STORE: 'pine-garden',
    DINEHALO_CLOUD_TOKEN: '12345678-1234-1234-1234-123456789abc',
    DINEHALO_CLOUD_URL: 'http://127.0.0.1:4389',
    DINEHALO_CLOUD_GENERATION: '1',
  })
})

it('checks cloud status without uploading, binds only on successful sync and never opens online orders from settings', async () => {
  const db = await initialize(':memory:')
  const ctx = { actor: 'owner', terminal: 'POS-test', requestId: 'read', role: 'owner' } as const
  const run = (action: string) => m9(db, { action }, ctx)
  const fetcher = vi.fn()
  try {
    vi.stubGlobal('fetch', fetcher)
    for (const key of ['URL', 'STORE', 'TOKEN', 'GENERATION'])
      vi.stubEnv('DINEHALO_CLOUD_' + key, undefined)
    expect((await run('status')).body).toMatchObject({ ok: true, issue: 'UNBOUND', bound: null })
    vi.stubEnv('DINEHALO_CLOUD_STORE', 'pine-garden')
    vi.stubEnv('DINEHALO_CLOUD_TOKEN', 'host-secret')
    vi.stubEnv('DINEHALO_CLOUD_URL', 'http://127.0.0.1:4389')
    const metadata = () => Response.json({ ok: true, version: 2, reason: 'new menu' })
    fetcher.mockResolvedValueOnce(metadata())
    const status = await run('status')
    expect(status.body).toMatchObject({
      ok: true,
      issue: null,
      bound: null,
      store: 'pine-garden',
      pending: 0,
      latest: 2,
      version: 0,
      lastSync: null,
    })
    expect(JSON.stringify(status)).not.toContain('host-secret')
    expect(fetcher.mock.calls[0]![0]).toContain('/hostStatus')
    const preview = { action: 'previewMenu', version: 2 }
    expect((await m9(db, preview, { ...ctx, role: 'cashier' })).status).toBe(403)
    expect((await m9(db, { ...preview, action: 'applyMenu' }, ctx)).body).toMatchObject({
      error: 'BOUND',
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const products = [{ code: 'T01', zh: '茶', en: 'Tea', base: 300 }]
    fetcher.mockResolvedValueOnce(Response.json({ ok: true, version: 2, products }))
    expect((await m9(db, preview, ctx)).body).toMatchObject({
      ok: true,
      bound: null,
      version: 0,
      latest: 2,
      products,
      auto: false,
      lastSync: null,
    })
    expect(fetcher.mock.calls[1]![0]).toContain('/hostPreview')
    fetcher.mockResolvedValueOnce(Response.json({ ok: true, version: 3, products }))
    expect((await m9(db, preview, ctx)).body).toMatchObject({ error: 'STALE_MENU' })
    fetcher.mockResolvedValueOnce(Response.json({ ok: true, version: 2, products: [{}] }))
    expect((await m9(db, preview, ctx)).body).toMatchObject({ error: 'INVALID_MENU' })
    fetcher.mockRejectedValueOnce(new Error('network'))
    expect((await run('connect')).body).toMatchObject({ error: 'OFFLINE' })
    fetcher.mockResolvedValueOnce(metadata())
    expect((await run('status')).body).toMatchObject({ bound: null })
    fetcher
      .mockResolvedValueOnce(
        Response.json({ ok: true, version: 2, through: 0, menu: {}, digest: 'not-activated' }),
      )
      .mockResolvedValueOnce(metadata())
    expect((await run('connect')).body).toMatchObject({
      ok: true,
      bound: 'pine-garden',
      version: 0,
      latest: 2,
      lastSync: expect.any(String),
    })
    fetcher.mockResolvedValueOnce(Response.json({ ok: true, version: 3 }))
    expect((await m9(db, { action: 'applyMenu', version: 2 }, ctx)).body).toMatchObject({
      error: 'STALE_MENU',
    })
    expect(fetcher.mock.calls.filter((c) => c[0].endsWith('/sync'))).toHaveLength(2)
    await sql`INSERT INTO m9_events(seq,id,day,kind,at,net) VALUES(1,'test',NULL,'sale','2026-12-31',100)`.execute(
      db,
    )
    const upload = await stageUpload(db)
    expect(upload).toBeDefined()
    fetcher.mockResolvedValueOnce(Response.json({ ok: true, through: 1, version: 3 }))
    const acknowledge = await upload!()
    await acknowledge()
    fetcher.mockResolvedValueOnce(metadata())
    expect((await run('status')).body).toMatchObject({ pending: 0, through: 1, version: 0, auto: true })
    expect(
      (await sql`SELECT seq FROM m9_audit WHERE actor='system' AND action='upload'`.execute(db)).rows,
    ).toHaveLength(1)
    const count = fetcher.mock.calls.length
    vi.stubEnv('DINEHALO_CLOUD_STORE', 'another')
    expect((await m9(db, preview, ctx)).body).toMatchObject({ error: 'BOUND' })
    expect((await run('status')).body).toMatchObject({ issue: 'BOUND' })
    expect((await run('connect')).body).toMatchObject({ error: 'BOUND' })
    expect((await m9(db, { action: 'status' }, { ...ctx, role: 'cashier' })).status).toBe(403)
    expect(fetcher).toHaveBeenCalledTimes(count)
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await db.destroy()
  }
})
