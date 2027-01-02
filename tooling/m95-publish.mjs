import { chromium, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createCloud } from '../apps/cloud-core/dist/server.js'

const { Client } = createRequire(new URL('../apps/cloud-core/package.json', import.meta.url))('pg')
const url = new URL(process.env.DINEHALO_TEST_PG)
if (url.hostname !== '127.0.0.1') throw Error('Local test PostgreSQL required')
const schema = 'publish_' + randomUUID().replaceAll('-', '')
const db = new Client({ connectionString: url.href })
await db.connect()
await db.query('CREATE SCHEMA ' + schema)
url.searchParams.set('options', '-c search_path=' + schema)
try {
  const { app, provision } = await createCloud(url.href)
  const slug = randomUUID(),
    key = randomUUID()
  try {
    await provision(slug, key, randomUUID())
    const origin = await app.listen({ host: '127.0.0.1', port: 0 })
    const browser = await chromium.launch({ channel: 'msedge' })
    try {
      const page = await browser.newPage({ viewport: { width: 1024, height: 768 } })
      page.setDefaultTimeout(6000)
      const at = (id) => page.locator('#' + id)
      const click = (id) => at(id).click()
      const approve = async (reason) => {
        await at('reason').fill(reason)
        await at('approve').check()
      }
      const versions = async () =>
        Number((await db.query('SELECT count(*) FROM ' + schema + '.menu_releases')).rows[0].count)
      await page.goto(origin + '/manage/' + slug)
      await at('token').fill(key)
      await click('login')
      await expect(at('base')).toHaveValue('0')
      await expect(at('base')).not.toBeEditable()
      await expect(at('publish')).toBeDisabled()
      await at('format').selectOption('mock')
      await click('import')
      await expect(at('notice')).toContainText('CSV')
      await at('format').selectOption('csv')
      await click('import')
      await expect(at('draft')).toHaveValue(/C12/)
      const samples = await at('samples').inputValue()
      await at('samples').fill('[{"code":"ZZ9","choices":[]}]')
      await click('preview')
      await expect(at('notice')).toContainText('ZZ9')
      await at('samples').fill(samples)
      await click('preview')
      await expect(at('result')).toContainText('1445')
      await expect(at('impact')).toContainText('0 → 2')
      const draft = await at('draft').inputValue()
      await approve('  ')
      await expect(at('publish')).toBeDisabled()
      await expect(at('requirements')).toContainText('发布理由')
      await at('approve').uncheck()
      await at('reason').fill('First release')
      await expect(at('publish')).toBeDisabled()
      await at('approve').check()
      await click('publish')
      await expect(at('receipt')).toContainText('V1')
      await expect(at('receipt')).toBeInViewport()
      await expect(at('base')).toHaveValue('1')
      await expect(at('summary')).toContainText('First release')
      await expect(at('publish')).toBeDisabled()
      await page.screenshot({ path: '.local/test/m95-receipt.png' })
      expect(await versions()).toBe(1)
      await at('item').selectOption('A01')
      await at('price').fill('5.25')
      await click('stage')
      await expect(at('impact')).toContainText('$4.95 → $5.25')
      await expect(at('impact')).toContainText('2 → 2')
      const edit = await at('draft').inputValue()
      expect(JSON.parse(edit).products).toEqual([{ code: 'A01', id: 'pine-A01', base: 525 }])
      await page.screenshot({ path: '.local/test/m96-update.png', fullPage: true })
      const concurrent = await app.inject({
        method: 'POST',
        url: '/api/' + slug + '/publish',
        headers: { authorization: 'Bearer ' + key },
        payload: { menu: JSON.parse(draft), samples: [], reason: 'Concurrent', base: 1, approved: true },
      })
      expect(concurrent.statusCode).toBe(200)
      await approve('Second draft')
      await click('publish')
      await expect(at('notice')).toContainText('V2')
      await expect(at('approve')).not.toBeChecked()
      await expect(at('draft')).toHaveValue(edit)
      await expect(at('reason')).toHaveValue('Second draft')
      await expect(at('publish')).toBeDisabled()
      await page.screenshot({ path: '.local/test/m95-conflict.png' })
      await click('refresh')
      await expect(at('base')).toHaveValue('2')
      await at('rollback').fill('1')
      await click('preview')
      await at('approve').check()
      await expect(at('publish')).toBeDisabled()
      await at('confirmReplace').check()
      await page.route('**/report', (route) => route.abort(), { times: 1 })
      await click('publish')
      await expect(at('receipt')).toContainText('V3')
      await expect(at('notice')).toContainText('刷新')
      expect(await versions()).toBe(3)
      await click('report')
      await expect(at('base')).toHaveValue('3')
      await page.setViewportSize({ width: 768, height: 1024 })
      expect(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
      ).toBe(true)
      await at('mode').selectOption('replace')
      await at('source').fill('A01,春卷,Roll,495,热档')
      await click('import')
      await expect(at('impact')).toContainText('2 → 1')
      await expect(at('impact')).toContainText('移除')
      await approve('Lost response')
      await expect(at('publish')).toBeDisabled()
      await at('confirmReplace').check()
      await page.route(
        '**/publish',
        async (route) => {
          await route.fetch()
          await route.abort()
        },
        { times: 1 },
      )
      await click('publish')
      await expect(at('notice')).toContainText('结果未确认')
      await expect(at('publish')).toBeDisabled()
      await click('report')
      await expect(at('base')).toHaveValue('4')
      expect(await versions()).toBe(4)
      console.log('M9.5 publish, validation, stale, rollback, refresh failure and lost response passed')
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
