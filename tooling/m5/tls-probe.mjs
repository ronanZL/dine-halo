import { execFileSync } from 'node:child_process'
import { request } from 'node:https'
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createServer } from '../../apps/store-core/src/server.ts'
import { storeNetwork } from '../../apps/store-core/src/config.ts'

// Disposable fixture. Trust only this process's test certificate for the positive case.
mkdirSync('.local/test', { recursive: true })
const dir = mkdtempSync('.local/test/https-')
const path = (file) => join(dir, file)
execFileSync(
  process.argv[2] ?? 'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    path('server.key'),
    '-out',
    path('server.crt'),
  ],
  { stdio: 'ignore' },
)
try {
  const { tls } = storeNetwork('store', '127.0.0.1', 443, dir)
  assert.throws(() => storeNetwork('store', '192.168.1.2', 443, dir))
  const app = await createServer({ dbPath: path('probe.sqlite'), store: true, tls })
  try {
    const base = await app.listen({ host: '127.0.0.1', port: 0 })
    assert.match(base, /^https:/)
    const setup = { v: 1, action: 'setup', name: 'Pine', newPin: '0382', confirm: '0382' }
    const call = (trusted, localAddress, input = setup, headers = {}) =>
      new Promise((resolve, reject) => {
        const req = request(
          base + '/api/identity',
          {
            method: 'POST',
            localAddress,
            agent: false,
            ...(trusted ? { ca: readFileSync(path('server.crt')) } : {}),
            headers: {
              Host: '127.0.0.1',
              'content-type': 'application/json',
              Origin: 'https://127.0.0.1',
              ...headers,
            },
          },
          (res) => {
            let body = ''
            res.setEncoding('utf8')
            res.on('data', (chunk) => {
              body += chunk
            })
            res.on('end', () =>
              resolve({ code: res.statusCode, cookie: res.headers['set-cookie']?.[0], body }),
            )
          },
        )
        req.on('error', reject)
        req.end(JSON.stringify(input))
      })
    await assert.rejects(call(false, '127.0.0.1'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
    assert.equal((await call(true, '127.0.0.2')).code, 403)
    const local = (input, headers) => call(true, '127.0.0.1', input, headers)
    await assert.rejects(local(setup, { Host: 'another.invalid' }), {
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    })
    for (const headers of [
      { Origin: 'http://127.0.0.1' },
      { Host: '127.0.0.1:8443' },
      { Origin: 'https://another.invalid' },
    ])
      assert.equal((await local(setup, headers)).code, 403)
    assert.equal((await local({ ...setup, v: 0 })).code, 409)
    const concurrent = await Promise.all([local(setup), local(setup)])
    assert.deepEqual(concurrent.map((r) => r.code).sort(), [200, 409])
    const created = concurrent.find((r) => r.code === 200)
    assert.ok(
      created.cookie.includes('Secure') &&
        created.cookie.includes('HttpOnly') &&
        created.cookie.includes('SameSite=Strict'),
    )
    const cookie = { Cookie: created.cookie.split(';')[0] }
    const login = { v: 1, action: 'login', pin: setup.newPin }
    const signed = await local(login, cookie)
    assert.equal(signed.code, 200)
    const auth = { ...cookie, Authorization: 'Bearer ' + JSON.parse(signed.body).token }
    const recover = {
      v: 1,
      action: 'recover',
      code: JSON.parse(created.body).recoveryCode,
      newPin: '8471',
      confirm: '8471',
    }
    const status = { v: 1, action: 'status' }
    assert.equal(
      (await call(true, '127.0.0.2', recover, { ...auth, 'X-Forwarded-For': '127.0.0.1' })).code,
      403,
    )
    assert.equal((await local(status, auth)).code, 200)
    const changed = await local(recover, cookie)
    assert.equal(changed.code, 200)
    const next = JSON.parse(changed.body).recoveryCode
    assert.ok(next && next !== recover.code)
    assert.equal((await local(status, auth)).code, 401)
    assert.equal((await local(recover, cookie)).code, 403)
    assert.equal((await local(login, cookie)).code, 409)
    assert.equal((await local({ ...login, pin: recover.newPin }, cookie)).code, 200)
    console.log(
      'PASS I01 I03 D08 HTTPS trust, host/origin/version, local-only bootstrap and recovery, stale credentials and Secure cookie',
    )
  } finally {
    await app.close()
  }
} finally {
  unlinkSync(path('server.key'))
}
