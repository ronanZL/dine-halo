import { chromium, expect } from '@playwright/test'
import { randomUUID, createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { createCloud } from '../apps/cloud-core/dist/server.js'

const { Client } = createRequire(new URL('../apps/cloud-core/package.json', import.meta.url))('pg')
const url = new URL(process.env.DINEHALO_TEST_PG)
if (url.hostname !== '127.0.0.1') throw Error('Local test PostgreSQL required')
const schema = 'login_' + randomUUID().replaceAll('-', '')
const db = new Client({ connectionString: url.href })
await db.connect()
await db.query('CREATE SCHEMA ' + schema)
url.searchParams.set('options', '-c search_path=' + schema)
try {
  let now = Date.now()
  const { app, provision } = await createCloud(url.href, () => now)
  try {
    const a = randomUUID(),
      b = randomUUID(),
      manager = randomUUID(),
      other = randomUUID(),
      next = randomUUID()
    await provision(a, manager, randomUUID())
    await provision(b, other, randomUUID())
    await db.query('UPDATE ' + schema + '.tenants SET through=7 WHERE slug=$1', [a])
    await db.query(
      'INSERT INTO ' + schema + '.menu_releases(slug,version,menu,reason) VALUES($1,1,$2,$3)',
      [a, {}, 'Trial menu'],
    )
    const origin = await app.listen({ host: '127.0.0.1', port: 0 })
    const browser = await chromium.launch({ channel: 'msedge' })
    try {
      const page = await browser.newPage({ viewport: { width: 1024, height: 768 } })
      const at = (id) => page.locator('#' + id)
      const login = async (key) => {
        await at('token').fill(key)
        await at('login').click()
      }
      const dashboard = async () => {
        await expect(page).toHaveURL(origin + '/manage/' + a)
        await expect(at('summary')).toContainText('"through": 7')
        await expect(at('summary')).toContainText('Trial menu')
        await expect(at('base')).toHaveValue('1')
        expect(
          await page.evaluate(
            () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
          ),
        ).toBe(true)
        await expect(at('token')).toHaveCount(0)
      }
      await page.goto(origin + '/manage/' + a)
      await expect(page).toHaveURL(origin + '/login/' + a)
      await expect(at('import')).toHaveCount(0)
      await at('token').fill('   ')
      await expect(at('login')).toBeDisabled()
      await login(other)
      await expect(at('notice')).toContainText(/凭据.*Invalid/i)
      await expect(at('notice')).not.toContainText('FORBIDDEN')
      await login(manager)
      await dashboard()
      expect(
        await page.evaluate(() => JSON.stringify([globalThis.localStorage, globalThis.sessionStorage])),
      ).toBe('[{},{}]')
      await page.setViewportSize({ width: 1366, height: 900 })
      await page.reload()
      await dashboard()
      const cookie = (await page.context().cookies(origin + '/api/' + a + '/report'))[0]
      expect(cookie.httpOnly && cookie.sameSite === 'Strict' && !cookie.value.includes(manager)).toBe(
        true,
      )
      const status = async (store, headers = {}) =>
        (
          await app.inject({
            method: 'POST',
            url: '/api/' + store + '/report',
            payload: {},
            headers: {
              cookie: cookie.name.replace(a, store) + '=' + cookie.value,
              'x-manager-session': '1',
              ...headers,
            },
          })
        ).statusCode
      expect(await status(a)).toBe(200)
      expect(await status(b)).toBe(403)
      expect(await status(a, { authorization: 'Bearer ' + other })).toBe(403)
      expect(await status(a, { cookie: '', authorization: 'Bearer ' + manager })).toBe(200)
      await page.goto(origin + '/manage/' + b)
      await expect(page).toHaveURL(origin + '/login/' + b)
      await page.goto(origin + '/manage/' + a)
      await dashboard()
      await at('logout').click()
      await expect(page).toHaveURL(origin + '/login/' + a)
      expect(await status(a)).toBe(403)
      await page.reload()
      await login(manager)
      await dashboard()
      await db.query('UPDATE ' + schema + '.tenants SET manager=$1 WHERE slug=$2', [
        createHash('sha256').update(next).digest('hex'),
        a,
      ])
      await at('report').click()
      await expect(at('notice')).toContainText(/失效.*expired/i)
      await login(next)
      await dashboard()
      now += 8 * 3600000
      await page.reload()
      await expect(at('notice')).toContainText(/失效.*expired/i)
      console.log('M9.3 login, invalid credential, reload, isolation, logout and revocation passed')
    } finally {
      await browser.close()
    }
  } finally {
    await app.close()
  }
} finally {
  await db.query('DROP SCHEMA ' + schema + ' CASCADE')
  await db.end()
}
