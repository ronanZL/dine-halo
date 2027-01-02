import { test, expect } from '@playwright/test'
import { createServer as httpServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import type * as Core from '../../apps/store-core/src/server.ts'
const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test.use({ trace: 'off', screenshot: 'off' })
test('M9.4 binding keeps web orders paused and displays the cloud release', async ({ page }, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const calls: string[] = []
  const heartbeats: unknown[] = []
  let offline = true
  let version = 2
  const probe = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let hold = false
  const cloud = httpServer((req, res) => {
    calls.push(req.url ?? '')
    if (offline) {
      res.destroy()
      return
    }
    res.setHeader('Content-Type', 'application/json')
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', async () => {
      if (hold && req.url?.endsWith('/hostStatus')) {
        probe.resolve()
        await release.promise
      }
      if (req.url?.endsWith('/heartbeat')) heartbeats.push(JSON.parse(body).paused)
      if (req.url?.endsWith('/hostPreview')) {
        res.end(
          JSON.stringify({
            ok: true,
            version,
            products:
              version === 3
                ? [
                    { code: 'C12', zh: '左宗鸡午餐套餐', en: 'Lunch special', base: 1295 },
                    { code: 'T01', zh: '茉莉花茶', en: 'Jasmine Tea', base: 250 },
                  ]
                : [
                    { code: 'T01', zh: '茉莉花茶', en: 'Jasmine Tea', base: 350 },
                    { code: 'T02', zh: '绿茶', en: 'Green Tea', base: 275 },
                  ],
          }),
        )
        return
      }
      res.end(
        JSON.stringify({
          ok: true,
          through: 0,
          version,
          reason: '测试菜单',
          orders: [],
          open: false,
        }),
      )
    })
  })
  await new Promise<void>((resolve) => cloud.listen(0, '127.0.0.1', resolve))
  const addr = cloud.address()
  if (!addr || typeof addr === 'string') throw Error('Missing port')
  const config = {
    DINEHALO_CLOUD_STORE: 'pine-garden',
    DINEHALO_CLOUD_TOKEN: randomUUID(),
    DINEHALO_CLOUD_GENERATION: '1',
    DINEHALO_CLOUD_URL: 'http://127.0.0.1:' + addr.port,
  }
  const previous = { ...process.env }
  Object.assign(process.env, config)
  try {
    const app = await createServer({
      store: true,
      simulation: true,
      dbPath: join(mkdtempSync(join(root, 'm91-')), 'm7', 'store.sqlite'),
      webRoot: join(process.cwd(), 'apps/pos/dist'),
    })
    try {
      const url = await app.listen({ host: '127.0.0.1', port: 0 })
      const setup = await page.request.post(url + '/api/identity', {
        headers: { 'x-command-id': randomUUID() },
        data: { v: 1, action: 'setup', name: '周店主', newPin: '0358', confirm: '0358' },
      })
      expect(setup.ok()).toBe(true)
      await page.goto(url)
      await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
      await page.keyboard.type('0358')
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
      await click('设置')
      await click('云端连接')
      await expect(page.getByText('待绑定', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '开启网页接单' })).toBeDisabled()
      await expect(page.getByText('网页接单 · Online orders')).toHaveCount(0)
      await expect(page.getByRole('alert')).toContainText('无法连接云端')
      await expect(page.getByRole('button', { name: '查看菜单更新' })).toBeDisabled()
      expect(calls.every((p) => p.endsWith('/hostStatus'))).toBe(true)
      offline = false
      // A slow remote probe must not occupy the local worker queue.
      hold = true
      const pending = page.waitForRequest(
        (r) => r.url().endsWith('/api/m9') && r.postDataJSON().action === 'status',
      )
      await click('刷新状态')
      await probe.promise
      const auth = (await pending).headers().authorization!
      const state = await page.request.get(url + '/api/state', {
        headers: { authorization: auth, 'X-Store-Version': '1' },
      })
      expect(state.ok()).toBe(true)
      hold = false
      release.resolve()
      await expect(page.getByText('云端在线', { exact: true })).toBeVisible()
      const apply = page.getByRole('button', { name: '确认应用 V2' })
      await expect(page.getByRole('button', { name: '查看菜单更新' })).toBeEnabled()
      await click('查看菜单更新')
      await expect(page.getByText('测试菜单', { exact: true })).toBeVisible()
      await expect(page.getByText('应用菜单前，请先绑定门店并同步营业数据。')).toBeVisible()
      await expect(apply).toBeDisabled()
      const preview = page.locator('.cloud-review')
      const row = (code: string) => preview.getByRole('row').filter({ hasText: code })
      await expect(preview.getByText('当前 7 道菜')).toBeVisible()
      await expect(preview.getByText('应用 V2 后 2 道菜')).toBeVisible()
      await expect(row('T01')).toContainText('调价')
      await expect(row('T01')).toContainText('$2.50')
      await expect(row('T01')).toContainText('$3.50')
      await expect(row('T02')).toContainText('新增')
      await expect(row('T02')).toContainText('$2.75')
      await expect(row('C12')).toContainText('移除')
      await expect(row('C12')).toContainText('左宗鸡')
      await page.locator('.cloud-review').screenshot({ path: info.outputPath('unbound.png') })
      await click('取消')
      await expect(apply).toHaveCount(0)
      expect(calls.every((p) => p.endsWith('/hostStatus') || p.endsWith('/hostPreview'))).toBe(true)
      await click('查看菜单更新')
      await click('前往绑定')
      await expect(page.getByRole('button', { name: '绑定并同步营业数据' })).toBeFocused()
      await click('绑定并同步营业数据')
      await expect(page.getByText('已绑定', { exact: true })).toBeVisible()
      await expect(page.getByTestId('web-availability')).toHaveText('暂停接单')
      await expect(page.getByText('最近心跳', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '暂停网页接单' })).toHaveCount(0)
      await click('同步营业数据')
      await expect(page.getByText('营业数据同步成功')).toBeVisible()
      await expect(page.getByText('本地菜单', { exact: true })).toBeVisible()
      await click('查看菜单更新')
      await expect(page.getByText('测试菜单', { exact: true })).toBeVisible()
      await expect(apply).toBeEnabled()
      await click('取消')
      version = 3
      await click('刷新状态')
      await expect(page.getByText('V3', { exact: true })).toBeVisible()
      await click('查看菜单更新')
      await expect(preview.getByText('应用 V3 后 2 道菜')).toBeVisible()
      await expect(preview).toContainText('5 道菜将从点餐菜单移除')
      await expect(preview.locator('tbody tr')).toHaveCount(7)
      await expect(preview.locator('tbody tr').filter({ hasText: '移除' })).toHaveCount(5)
      await expect(row('T01')).toContainText('保留')
      await expect(row('C12')).toContainText('改名')
      await expect(row('C12')).toContainText('原名')
      await expect(row('C12')).toContainText('Lunch special')
      await expect(row('A01')).toContainText('不再提供')
      expect(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.screenshot({ path: info.outputPath('replacement.png') })
      const language = page.getByLabel('语言 / Language')
      await language.selectOption('en')
      await expect(row('A01')).toContainText('Not offered')
      await expect(row('C12')).toContainText('Previously')
      expect(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.screenshot({ path: info.outputPath('replacement-en.png') })
      await language.selectOption('zh')
      await click('取消')
      expect(heartbeats.length).toBeGreaterThan(0)
      expect(heartbeats.every((paused) => paused === true)).toBe(true)
      expect(calls.some((p) => p.endsWith('/hostMenu'))).toBe(false)
      await expect(page.getByTestId('web-alert')).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('connection.png') })
    } finally {
      release.resolve()
      await page.close()
      await app.close()
    }
  } finally {
    for (const key of Object.keys(config)) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
    cloud.close()
  }
})
