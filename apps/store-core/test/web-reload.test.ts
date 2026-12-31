import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { createServer } from '../src/server.ts'
import { testDirectory } from './upgrade-fixture.ts'

it.each([true, false])('refreshing a terminal during a rebuild, simulation=%s', async (simulation) => {
  const webRoot = testDirectory()
  const assets = join(webRoot, 'assets')
  mkdirSync(assets)
  const index = (version: string) =>
    writeFileSync(
      join(webRoot, 'index.html'),
      `<script src="/assets/${version}.js"></script><link href="/assets/${version}.css"></html>`,
    )
  for (const file of ['a.js', 'a.css', 'b.js', 'private.js']) writeFileSync(join(assets, file), file)
  index('a')
  const dir = join(webRoot, simulation ? 'm7' : 'store')
  mkdirSync(dir)
  const app = await createServer({ dbPath: join(dir, 'store.sqlite'), store: true, simulation, webRoot })
  try {
    const page = () => app.inject('/?store=1')
    expect((await page()).body).toContain('a.js')
    index('b')
    expect((await page()).body).toContain('a.js')
    expect((await app.inject('/assets/b.js')).statusCode).toBe(404)
    writeFileSync(join(assets, 'b.css'), 'b.css')
    const result = await page()
    expect(result.headers['cache-control']).toBe('no-store')
    expect(result.body).toContain(simulation ? 'b.js' : 'a.js')
    expect((await app.inject('/assets/a.js')).body).toBe('a.js')
    expect((await app.inject('/assets/private.js')).statusCode).toBe(404)
    if (simulation) {
      expect((await app.inject('/assets/b.js')).body).toBe('b.js')
      expect((await app.inject('/assets/b.css')).body).toBe('b.css')
    }
  } finally {
    await app.close()
  }
})
