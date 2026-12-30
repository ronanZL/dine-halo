import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { createServer } from '../src/server.ts'

function fixture() {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  return join(mkdtempSync(join(root, 'm55-host-')), 'store', 'main.sqlite')
}

async function duplicate(dbPath: string) {
  const extra = await createServer({ dbPath, store: true })
  await extra.close()
}

it('L05 prevents two workers from owning one database and releases the lock on orderly shutdown', async () => {
  const dbPath = fixture()
  const first = await createServer({ dbPath, store: true })
  try {
    await expect(duplicate(dbPath)).rejects.toThrow('Store Core already running')
    expect((await first.inject('/api/health')).json()).toEqual({ ok: true })
    const reader = new Database(dbPath, { readonly: true })
    try {
      expect(reader.pragma('quick_check', { simple: true })).toBe('ok')
    } finally {
      reader.close()
    }
    await duplicate(fixture())
  } finally {
    await first.close()
  }
  await duplicate(dbPath)
})

it('L05 rejects another process before migration, then recovers after forced exit with identity intact', async () => {
  const dbPath = fixture()
  const child = fork(new URL('./m55-host-fixture.ts', import.meta.url), [dbPath], {
    execArgv: [],
    windowsHide: true,
  })
  const exited = once(child, 'exit')
  try {
    const url = await Promise.race([
      once(child, 'message').then(([address]) => String(address)),
      exited.then(() => null),
    ])
    if (!url) throw Error('Test host failed to start')
    const setup = await fetch(url + '/api/identity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: 1, action: 'setup', name: 'Pine', newPin: '0372', confirm: '0372' }),
    })
    expect(await setup.json()).toMatchObject({ ok: true, initialized: true })
    await expect(duplicate(dbPath)).rejects.toThrow('Store Core already running')
    expect(await (await fetch(url + '/api/health')).json()).toEqual({ ok: true })
  } finally {
    child.kill('SIGKILL')
    await exited
  }
  const restored = await createServer({ dbPath, store: true })
  try {
    const status = await restored.inject({
      method: 'POST',
      url: '/api/identity',
      payload: { v: 1, action: 'status' },
    })
    expect(status.json()).toMatchObject({ ok: true, initialized: true })
  } finally {
    await restored.close()
  }
})

it('L05 failed startup after acquiring ownership does not strand the database', async () => {
  const dbPath = fixture()
  await duplicate(dbPath)
  const key = dbPath + '.contact-key'
  renameSync(key, key + '.held')
  try {
    await expect(duplicate(dbPath)).rejects.toThrow('Missing or invalid contact key')
  } finally {
    renameSync(key + '.held', key)
  }
  await duplicate(dbPath)
})
