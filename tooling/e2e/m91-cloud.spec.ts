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
      res.end(
        JSON.stringify({
          ok: true,
          through: 0,
          version: 2,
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
