import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseBundle, verifyWrapper, allowedFile } from './bundle.mjs'

test('wrapper is never implied, wrong hash and unknown flags stop packaging', () => {
  for (const args of [
    ['51423'],
    ['51423', '--winsw-sha256=bad'],
    ['51423', '--runtime-only', '--install'],
    ['5173', '--runtime-only'],
  ])
    assert.throws(() => parseBundle(args))
  assert.equal(parseBundle(['51423', '--runtime-only']).hash, undefined)
  assert.match(parseBundle(['51423', '--service']).hash, /^[a-f0-9]{64}$/)
  assert.throws(() => verifyWrapper(Buffer.from('wrong')), /digest/)
})

test('exclude runtime secrets, dev trees, and unsupported native modules', () => {
  for (const name of [
    '.env.local',
    'test/example.js',
    'node_modules/other/index.js',
    'server.key',
    'client.pem',
    'db.sqlite',
    'prebuilds/linux-x64.node',
    'store.log',
    'src/demo.ts',
  ])
    assert.equal(allowedFile(name), false, name)
  for (const name of [
    'dist/index.js',
    'index.html',
    'package.json',
    'prebuilds/win32-x64.node',
    'lib/core.cjs',
  ])
    assert.equal(allowedFile(name), true, name)
})
