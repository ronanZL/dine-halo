import { test } from 'node:test'
import assert from 'node:assert/strict'
import { target, allowed, webPreferences } from './electron-policy.mjs'
test('D08 desktop pins one numeric store origin and one document', () => {
  for (const origin of [
    'http://127.0.0.1:49153',
    'https://10.0.4.8',
    'https://192.168.1.200:49199',
    'https://172.16.0.1',
    'https://172.31.255.2',
    'https://127.0.0.1:9443',
  ]) {
    assert.equal(target(origin), origin + '/?store=1')
  }
  for (const input of [
    undefined,
    '',
    'file:///app',
    'javascript:void(0)',
    'http://localhost:4000',
    'http://127.1',
    'http://0x7f000001',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://10.1.1.1:49152',
    'https://example.org',
    'https://user@10.1.1.1',
    'https://10.2.3.4?',
    'https://10.2.3.4#',
    'https://10.2.3.4/',
    'https://10.2.3.4/a/..',
    'https://10.2.3.4:0034',
    'https://172.32.0.2',
    'https://172.15.0.2',
    'https://192.169.0.1',
    'https://192.168.0.1.example.org',
    'https://169.254.2.1',
    'https://10.1.1.1\n',
  ])
    assert.throws(() => target(input))
})
test('D08 desktop prevents off-origin assets, API, frames and event redirects', () => {
  const origin = 'https://192.168.1.2:55151',
    entry = target(origin)
  const check = (resourceType, url, method = 'GET') => allowed(entry, { resourceType, url, method })
  assert.ok(check('mainFrame', entry))
  assert.ok(check('script', origin + '/assets/index-A3.js'))
  assert.ok(check('stylesheet', origin + '/assets/index-X.css'))
  assert.ok(check('xhr', origin + '/api/identity', 'POST'))
  assert.ok(check('xhr', origin + '/api/state'))
  assert.ok(check('webSocket', 'wss://192.168.1.2:55151/api/events?v=1'))
  assert.ok(!check('webSocket', 'ws://192.168.1.2:55151/api/events?v=1'))
  for (const url of [
    origin,
    origin + '/?identity=1',
    entry + '#tab',
    entry + '&extra=1',
    'data:text/html,test',
    'file:///test',
    'https://192.168.1.2:55152/?store=1',
  ])
    assert.ok(!check('mainFrame', url))
  assert.ok(!check('subFrame', entry))
  assert.ok(!check('script', 'https://other.example/assets/runtime.js'))
  assert.ok(!check('xhr', origin + '/api/identity'))
  assert.ok(!check('xhr', origin + '/api/state?redirect=true'))
  assert.ok(!check('xhr', origin + '/api/commands', 'GET'))
  assert.ok(!check('xhr', origin + '/api/unknown', 'POST'))
})
test('L05 desktop uses isolated persisted partitions without renderer Node or developer tools', () => {
  const prefs = webPreferences(target('http://127.0.0.1:50001'))
  assert.equal(prefs.nodeIntegration, false)
  assert.equal(prefs.sandbox, true)
  assert.equal(prefs.contextIsolation, true)
  assert.equal(prefs.devTools, false)
  assert.equal(prefs.webSecurity, true)
  assert.equal(prefs.webviewTag, false)
  assert.equal(prefs.allowRunningInsecureContent, false)
  assert.match(prefs.partition, /^persist:/)
  assert.notEqual(prefs.partition, webPreferences(target('http://127.0.0.1:50002')).partition)
})
