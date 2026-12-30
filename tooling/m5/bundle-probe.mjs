import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

export async function probeBundle(stage, port) {
  const base = 'http://127.0.0.1:' + port
  const child = spawn(
    join(stage, 'runtime/node.exe'),
    [
      '--permission',
      '--allow-worker',
      '--allow-addons',
      '--allow-net',
      '--allow-fs-read=' + stage,
      '--allow-fs-write=' + stage,
      'apps/store-core/dist/main.js',
    ],
    {
      cwd: stage,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        SystemRoot: process.env.SystemRoot,
        DINEHALO_ENV: 'store',
        STORE_PORT: String(port),
        DINEHALO_APPROVAL_MODE: 'relaxed',
      },
    },
  )
  const stopped = once(child, 'close')
  try {
    const [line] = await Promise.race([
      once(child.stdout, 'data', { signal: globalThis.AbortSignal.timeout(15000) }),
      stopped.then(() => {
        throw Error('Packaged service failed to start')
      }),
    ])
    assert.equal(String(line).trim(), 'Store Core ' + base)
    const get = (route, init) =>
      globalThis.fetch(base + route, { signal: globalThis.AbortSignal.timeout(5000), ...init })
    assert.equal((await (await get('/api/health')).json()).ok, true)
    const headers = { 'content-type': 'application/json', 'x-store-version': '1' }
    const identity = await get('/api/identity', {
      method: 'POST',
      headers,
      body: JSON.stringify({ v: 1, action: 'status' }),
    })
    assert.equal((await identity.json()).initialized, false)
    assert.equal((await (await get('/api/state', { headers })).json()).ok, false)
    assert.ok(existsSync(join(stage, '.local/store/store.sqlite')))
    const page = await get('/')
    assert.equal(page.url, base + '/?store=1')
    assert.ok(page.ok)
    const assets = [...(await page.text()).matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)]
    assert.ok(assets.length)
    for (const [, asset] of assets) assert.ok((await get(asset)).ok)
    console.log('PASS packaged Node, Store Core, SQLite worker, anonymous refusal and POS assets')
  } finally {
    if (child.exitCode === null) child.kill()
    await stopped
  }
}
