import { confirmTable } from './dining.ts'
import { test, expect, type Page } from '@playwright/test'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync } from 'node:fs'
import type { State } from '../../packages/contracts/src/index.ts'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })

test.use({ hasTouch: true })
test('Q02 Q03 Q06 Q15 Q16 counter order, resume and settle', async ({ page, context }, info) => {
  const dir = join(process.cwd(), '.local', 'test')
  mkdirSync(dir, { recursive: true })
  const app = await createServer({ dbPath: join(mkdtempSync(join(dir, 'quick-')), 'store.sqlite') })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const click = (name: string | RegExp) => button(page, name).click()
  const shot = async (name: string) => {
    await page.screenshot({ path: info.outputPath(name + '.png') })
    expect(
      await page
        .locator('main,.workspace,aside,.modal,.dish')
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
        ),
    ).toEqual([])
  }
  try {
    await page.goto(pos.url)
    await button(page, '快单').tap()
    await expect(page.getByRole('dialog')).toContainText('营业日')
    await click('取消')
    await click('开启营业日')
    await expect(button(page, /A03/)).toContainText('空闲')
    await expect(button(page, '快单')).toBeEnabled()
    await button(page, '快单').press('Enter')
    await expect(button(page, /外带 To Go/)).toHaveAttribute('aria-pressed', 'true')
    await shot('quick')
    await click(/C12/)
    await click(/蛋花汤/)
    await click('关闭')
    await expect(page.getByRole('dialog')).toContainText('放弃')
    await click('继续选配')
    await button(page, /加入订单.*12.95/).dblclick()
    await expect(page.getByRole('heading', { name: /外带.*001/ })).toBeVisible()
    await expect(page.getByRole('group', { name: '菜品归属' })).toHaveCount(0)
    await click(/店内 Eat In/)
    await click('取消')
    await click(/店内 Eat In/)
    await click('确认切换')
    await expect(page.getByRole('heading', { name: /店内.*001/ })).toBeVisible()
    await click('堂食')
    await expect(page.getByText('空闲 8')).toBeVisible()
    await shot('counter-floor')
    const second = await context.newPage()
    await second.goto(pos.url)
    await button(second, '快单').click()
    await expect(second.getByLabel('查找未结快单')).toHaveCSS('flex-grow', '0')
    await second.getByLabel('查找未结快单').fill('001')
    await button(second, /续点.*001/).click()
    await button(second, '提交厨房').click()
    await button(second, '确认提交').click()
    await expect(button(second, '现金结账')).toBeEnabled()
    await second.close()
    await page.reload()
    if (info.project.name === '1024') {
      await page.route('**/api/state', (route) => route.abort('failed'))
      await page.reload()
      await expect(page.getByRole('alert')).toContainText('门店主机失联')
      // Keep the outage in place until the manual retry has actually fired.
      // Otherwise an automatic refresh can remove the button before the click.
      await Promise.all([
        page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/state')),
        click('重新连接'),
      ])
      await page.unroute('**/api/state')
      await expect(button(page, '厨房')).toBeVisible({ timeout: 10000 })
    }
    await click('厨房')
    await expect(page.locator('.kitchen-progress-card').first()).toContainText(/店内.*001/)
    await click('营业')
    await click('日结')
    await expect(button(page, '确认日结')).toBeDisabled()
    await click('关闭')
    await click(/处理.*001/)
    await click('现金结账')
    await click('$30')
    await click('确认收款')
    await expect(page.getByRole('status')).toContainText('找零 $17.05')
    await click('快单')
    await click(/C12/)
    await click(/蛋花汤/)
    await page.route(
      '**/api/commands',
      async (route) => {
        expect((await route.fetch()).ok()).toBe(true)
        await route.abort('failed')
      },
      { times: 1 },
    )
    await click(/加入订单.*12.95/)
    await expect(page.getByText(/创建快单结果待查/).first()).toBeVisible()
    await page.reload()
    await click('用原命令重试')
    await expect(page.getByRole('heading', { name: /外带.*002/ })).toBeVisible()
    await shot('quick-saved')
    await click('提交厨房')
    await click('确认提交')
    await click('现金结账')
    await click('$30')
    await click('确认收款')
    await click('订单')
    await page.getByLabel('查找订单').fill('002')
    await expect(page.locator('summary')).toHaveCount(1)
    await expect(page.locator('summary')).toContainText(/外带.*002/)
    await click('营业')
    await click('日结')
    await click('确认日结')
    await expect(page.getByText('已日结', { exact: false })).toBeVisible()
    const state: State = await (await page.request.get(pos.url + '/api/state')).json()
    expect(state.days[0]?.report?.net).toBe(2590)
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})

test('Q17 old host blocks quick entry, upgraded host accepts activated D12 and additions', async ({
  page,
}, info) => {
  const dir = join(process.cwd(), '.local', 'test')
  mkdirSync(dir, { recursive: true })
  const app = await createServer({ dbPath: join(mkdtempSync(join(dir, 'quick-host-')), 'store.sqlite') })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const click = (name: string | RegExp) => button(page, name).click()
  try {
    await page.goto(pos.url)
    await click('菜单管理')
    await click('试算与激活')
    await page.getByLabel('操作原因').fill('快单测试')
    await page.getByLabel('演示经理批准').check()
    await click('激活此版本')
    await click('开启营业日')
    await expect(button(page, /A03/)).toContainText('空闲')
    await page.route('**/api/state', async (route) => {
      const response = await route.fetch()
      const snapshot = await response.json()
      delete snapshot.capabilities
      await route.fulfill({ response, json: snapshot })
    })
    await page.reload()
    await expect(button(page, '快单')).toBeDisabled()
    await expect(page.getByText(/门店核心服务不支持快单/)).toBeVisible()
    await expect(button(page, /A03/)).toBeEnabled()
    await page.unroute('**/api/state')
    await page.reload()
    await click('快单')
    await click(/D12/)
    await expect(page.getByRole('heading', { name: /外带.*001/ })).toBeVisible()
    await click(/D12/)
    await expect(page.getByText(/共 2 份/)).toBeVisible()
    await page.screenshot({ path: info.outputPath('quick-d12.png') })
    await click('堂食')
    await click(/A03/)
    await confirmTable(page, 2)
    await click(/D12/)
    await expect(page.getByText(/共 1 份/)).toBeVisible()
    const s: State = await (await page.request.get(pos.url + '/api/state')).json()
    expect(s.orders.map((o) => [o.tableId, o.pickup, o.total])).toEqual([
      ['A03', null, 1495],
      [null, 1, 2990],
    ])
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
