import { chromium, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloud } from '../apps/cloud-core/dist/server.js'
import { createServer } from '../apps/store-core/dist/server.js'

const { Client } = createRequire(new URL('../apps/cloud-core/package.json', import.meta.url))('pg')
const Database = createRequire(new URL('../apps/store-core/package.json', import.meta.url))(
  'better-sqlite3',
)
const pg = new URL(process.env.DINEHALO_TEST_PG)
if (pg.hostname !== '127.0.0.1') throw Error('Local test PostgreSQL required')
const schema = 'browser_' + randomUUID().replaceAll('-', '')
const db = new Client({ connectionString: pg.href })
const slug = randomUUID(),
  manager = randomUUID(),
  host = randomUUID()
mkdirSync('.local/test', { recursive: true })
const dir = mkdtempSync(resolve('.local/test/linked-'))
const config = {
  store: true,
  dbPath: dir + '/store.sqlite',
  webRoot: resolve('apps/pos/dist'),
}
const listen = { host: '127.0.0.1', port: 0 }
let app, core, browser
await db.connect()
await db.query('CREATE SCHEMA ' + schema)
pg.searchParams.set('options', '-c search_path=' + schema)
try {
  let offset = 0
  const cloud = await createCloud(pg.href, () => Date.now() + offset)
  app = cloud.app
  await cloud.provision(slug, manager, host, true)
  const url = await app.listen(listen)
  Object.assign(process.env, {
    DINEHALO_CLOUD_STORE: slug,
    DINEHALO_CLOUD_TOKEN: host,
    DINEHALO_CLOUD_URL: url,
    DINEHALO_CLOUD_GENERATION: '1',
  })
  core = await createServer(config)
  let target = await core.listen(listen)
  browser = await chromium.launch({ channel: 'msedge' })
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => console.error(e.message))
  const click = (id) => page.locator('#' + id).click()
  await page.goto(url + '/manage/' + slug)
  await page.locator('#token').fill(manager)
  await click('login')
  await expect(page.locator('#summary')).toContainText('through')
  await click('import')
  await expect(page.locator('#draft')).toHaveValue(/C12/)
  const draft = JSON.parse(await page.locator('#draft').inputValue())
  draft.lunchHours = '* 00:00-24:00'
  await page.locator('#draft').fill(JSON.stringify(draft))
  await click('preview')
  await expect(page.locator('#result')).toContainText('1445')
  await page.locator('#reason').fill('Trial')
  await page.locator('#approve').check()
  await click('publish')
  await expect(page.locator('#base')).toHaveValue('1')

  // Keep the device cookie across a full POS page close and Store Core restart.
  const station = await browser.newContext({ viewport: { width: 1024, height: 768 } })
  station.setDefaultTimeout(15000)
  const setup = await station.request.post(target + '/api/identity', {
    headers: { 'x-command-id': randomUUID() },
    data: { v: 1, action: 'setup', name: '周店主', newPin: '0358', confirm: '0358' },
  })
  expect(setup.ok()).toBe(true)
  const signIn = async () => {
    const pos = await station.newPage()
    pos.on('pageerror', (e) => console.error(e.message))
    await pos.goto(target)
    await expect(pos.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await pos.keyboard.type('0358')
    return pos
  }
  let pos = await signIn()
  const btn = (name) => pos.getByRole('button', { name, exact: true })
  const connection = async () => {
    await pos.locator('button[data-settings]').click()
    await btn('云端连接').click()
  }
  const toggle = async (enabled) => {
    await btn(enabled ? '开启网页接单' : '暂停网页接单').click()
    await expect(pos.getByTestId('web-availability')).toContainText(enabled ? '开放接单' : '暂停接单')
  }
  await btn('开启营业日').click()
  await connection()
  await btn('绑定并同步营业数据').click()
  await expect(pos.getByText('已绑定', { exact: true })).toBeVisible()
  await expect(pos.getByTestId('web-availability')).toContainText('暂停接单')
  await btn('返回收银').click()
  await expect(pos.getByTestId('menu-alert')).toBeVisible({ timeout: 12000 })
  await connection()
  await expect(pos.getByText('本地菜单', { exact: true })).toBeVisible()
  await btn('查看菜单更新').click()
  await btn('确认应用 V1').click()
  await expect(pos.getByText('菜单已更新', { exact: true })).toBeVisible()
  await expect(pos.getByTestId('web-availability')).toContainText('暂停接单')
  await toggle(true)
  await pos.screenshot({ path: dir + '/connection.png' })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url + '/shop/' + slug)
  await expect(page.locator('#hours')).toContainText('营业中')
  await page.locator('select').nth(1).selectOption('fried')
  await page.locator('article button').first().click()
  await click('lang')
  await expect(page.locator('#bag')).toContainText('fried')
  await page.locator('#name').fill('Lin')
  const quoted = page.waitForRequest((req) => req.url().endsWith('/quote'))
  await click('quote')
  await expect(page.locator('#price')).toContainText('$14.45')
  const quote = (await quoted).postDataJSON()
  const submit = () =>
    page.request.post(url + '/api/' + slug + '/submit', {
      data: { ...quote, id: randomUUID(), secret: randomUUID(), total: 1445 },
    })
  // A customer with an already quoted bag must still be refused after pause.
  await toggle(false)
  expect(await (await submit()).json()).toMatchObject({ ok: false, error: 'PAUSED' })
  await page.bringToFront()
  await expect(page.locator('#hours')).toContainText('Orders paused', { timeout: 12000 })
  await expect(page.locator('#send')).toBeDisabled()
  await toggle(true)
  await btn('返回收银').click()
  await btn('堂食').click()
  await click('reload')
  await expect(page.locator('#reload')).toBeEnabled()
  await expect(page.locator('#hours')).toContainText('Open')
  await click('quote')
  await expect(page.locator('#price')).toContainText('$14.45')
  await click('send')
  await expect(page.locator('#tracking')).toContainText('pending')
  await page.reload()
  await click('track')
  await expect(page.locator('#tracking')).toContainText('pending')
  await pos.bringToFront()
  const alert = () => pos.getByTestId('web-alert')
  await expect(alert()).toContainText('1', { timeout: 15000 })
  await expect(btn('堂食')).toHaveAttribute('aria-current', 'page')
  await pos.screenshot({ path: dir + '/floor.png' })
  await alert().click()
  await expect(pos.getByText(/菜单 V1/)).toContainText('开放接单')
  await btn('刷新网页订单').click()
  await expect(btn('确认接单')).toHaveCount(1)
  await pos.screenshot({ path: dir + '/pos.png' })
  await btn('确认接单').click()
  await expect(pos.getByText('暂无待接网页订单')).toBeVisible()
  await expect(alert()).toHaveCount(0, { timeout: 12000 })
  await expect
    .poll(
      async () => {
        await click('track')
        await expect(page.locator('#track')).toBeEnabled()
        return page.locator('#tracking').textContent()
      },
      { timeout: 15000 },
    )
    .toContain('accepted')
  await page.screenshot({ path: dir + '/tracking.png' })
  console.log(
    'verified menu review, pause, reopening, floor alert, manual acceptance and guest tracking',
  )

  // Prove that both heartbeat and inbox work with no POS page and no API polling from a terminal.
  await pos.close()
  const heartbeat = async () =>
    Number(
      (await db.query('SELECT heartbeat FROM ' + schema + '.tenants WHERE slug=$1', [slug])).rows[0]
        .heartbeat,
    )
  const before = await heartbeat()
  await expect.poll(heartbeat, { timeout: 22000 }).toBeGreaterThan(before)
  const second = await (await submit()).json()
  expect(second).toMatchObject({ ok: true, status: 'pending' })
  const inbox = () => {
    const sqlite = new Database(config.dbPath, { readonly: true, fileMustExist: true })
    try {
      return sqlite.prepare('SELECT id,orderId FROM m9_inbox WHERE id=?').get(second.id)
    } finally {
      sqlite.close()
    }
  }
  await expect.poll(inbox, { timeout: 12000 }).toEqual({ id: second.id, orderId: null })
  await core.close()
  const stopped = await heartbeat()
  offset = 61000
  expect(await (await submit()).json()).toMatchObject({ ok: false, error: 'PAUSED' })
  core = await createServer(config)
  target = await core.listen(listen)
  await expect.poll(heartbeat, { timeout: 22000 }).toBeGreaterThan(stopped)
  expect(inbox()).toEqual({ id: second.id, orderId: null })
  pos = await signIn()
  await expect(alert()).toContainText('1', { timeout: 15000 })
  await connection()
  await expect(pos.getByTestId('web-availability')).toContainText('开放接单')
  await toggle(false)
  await btn('返回收银').click()
  await btn('订单').click()
  await btn('网页订单').click()
  await expect(pos.getByText(/菜单 V1/)).toContainText('暂停接单')
  await expect(pos.getByText(second.id, { exact: false })).toBeVisible()
  await expect(btn('确认接单')).toHaveCount(1)
  await btn('确认接单').click()
  await expect(alert()).toHaveCount(0, { timeout: 12000 })
  await expect
    .poll(inbox, { timeout: 12000 })
    .toMatchObject({ id: second.id, orderId: expect.any(String) })
  console.log(
    'verified background intake without POS, restart, pending order recovery, manual acceptance during pause',
    dir,
  )
} finally {
  await browser?.close()
  await core?.close()
  await app?.close()
  await db.query('DROP SCHEMA ' + schema + ' CASCADE')
  await db.end()
}
