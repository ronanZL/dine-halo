import assert from 'node:assert/strict'
import { test } from 'node:test'
import { servicePreview } from './service.ts'

const stage = [
  'DineHaloLab.exe',
  'runtime/node.exe',
  'apps/store-core/dist/main.js',
  'apps/store-core/dist/platform/worker.js',
  'apps/pos/dist/index.html',
  'node_modules/better-sqlite3/prebuilds/win32-x64.node',
] as const

test('L05 preview refuses partial bundles, including a missing worker', () => {
  for (const missing of stage) {
    assert.throws(
      () =>
        servicePreview(51423, (path) =>
          stage.some((file) => file === path && file !== missing) ? 'file' : 'missing',
        ),
      { message: 'Missing or invalid lab file: ' + missing + ' (missing)' },
    )
  }
})

test('L04 preview refuses inherited environment files, runtime data and linked files', () => {
  for (const extra of ['.env', '.local']) {
    assert.throws(() => servicePreview(51423, (path) => (path === extra ? 'file' : 'missing')), /dirty/)
  }
  assert.throws(
    () => servicePreview(51423, (path) => (path === stage[0] ? 'linked' : 'missing')),
    /linked/,
  )
})

test('L05 preview rejects default dev ports, malformed ports and non-lab ranges', () => {
  for (const port of [4310, 5173, 0, 49151, 65536, 51423.2, NaN]) {
    assert.throws(() => servicePreview(port, () => 'missing'), /port/)
  }
})

test('L05 isolated preview uses local runtime and quoted Store Core path without desktop startup', () => {
  const xml = servicePreview(51423, (path) => (stage.some((file) => file === path) ? 'file' : 'missing'))
  assert.ok(xml.includes('<executable>%BASE%\\runtime\\node.exe</executable>'))
  assert.ok(xml.includes('<arguments>"%BASE%\\apps\\store-core\\dist\\main.js"</arguments>'))
  assert.ok(xml.includes('<env name="STORE_PORT" value="51423"/>'))
  assert.ok(xml.includes('<env name="DINEHALO_ENV" value="store"/>'))
  assert.ok(xml.includes('<env name="DINEHALO_APPROVAL_MODE" value="relaxed"/>'))
  assert.ok(xml.includes('<startmode>Automatic</startmode>'))
  assert.doesNotMatch(xml, /electron|0\.0\.0\.0|password|secret/i)
})
