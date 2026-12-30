import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createServer } from '../src/server.ts'

it('D08 serves only the packaged terminal and refuses incomplete installations', async () => {
  const root = join(process.cwd(), '.local/test')
  mkdirSync(root, { recursive: true })
  const webRoot = mkdtempSync(join(root, 'm55-'))
  const config = { store: true, webRoot, dbPath: join(webRoot, 'data.sqlite') }
  mkdirSync(join(webRoot, 'assets'))
  writeFileSync(join(webRoot, 'index.html'), '<script src="/assets/main.js"></script>')
  await expect(createServer(config)).rejects.toThrow()
  writeFileSync(join(webRoot, 'assets/main.js'), 'export {}')
  writeFileSync(join(webRoot, 'assets/debug.js'), 'excluded')
  const app = await createServer(config)
  try {
    expect((await app.inject('/?identity=1')).headers.location).toBe('/?store=1')
    const page = await app.inject('/?store=1')
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(page.headers['cache-control']).toBe('no-store')
    expect((await app.inject('/assets/main.js')).body).toBe('export {}')
    for (const path of [
      '/assets/debug.js',
      '/assets/data.sqlite',
      '/assets/..%2fdata.sqlite',
      '/api/unknown',
      '/.env',
    ])
      expect((await app.inject(path)).statusCode).toBe(404)
    expect(
      (await app.inject({ url: '/?store=1', headers: { host: 'example.invalid' } })).statusCode,
    ).toBe(403)
  } finally {
    await app.close()
  }
})
