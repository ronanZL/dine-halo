import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'
const path = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(path)
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
test.use({ hasTouch: true })
test('B02–B10 store configuration and independent terminal languages', async ({
  page,
  context,
}, info) => {
  mkdirSync('.local/test', { recursive: true })
  const app = await createServer({ dbPath: mkdtempSync('.local/test/settings-') + '/store.sqlite' })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const peer = await context.newPage()
  const click = (name: string) => btn(page, name).click()
  async function shot(id: string) {
    await page.screenshot({ path: info.outputPath(id + '.png') })
    expect(
      await page
        .locator('.modal,.settings,main,nav')
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
        ),
    ).toEqual([])
  }
  try {
    await peer.goto(pos.url)
    await page.goto(pos.url)
    await btn(page, '设置').tap()
    await page.getByLabel('中文店名').fill('松庭测试')
    await page.getByLabel('门店电话').fill('212-555-0100')
    const logo = page.locator('input[type=file]')
    await logo.setInputFiles({
      name: 'demo.png',
      mimeType: 'image/png',
      buffer: await page.locator('nav svg').first().screenshot(),
    })
    await expect(page.locator('.settings img')).toBeVisible()
    await click('移除')
    await expect(page.locator('.settings img')).toHaveCount(0)
    await logo.setInputFiles({
      name: 'demo.png',
      mimeType: 'image/png',
      buffer: await page.locator('nav svg').first().screenshot(),
    })
    await expect(page.locator('.settings img')).toBeVisible()
    await click('营业设置')
    await page.getByLabel('门店时区').fill('America/Chicago')
    await shot('hours')
    await click('税率设置')
    await page.getByLabel('默认税率（%）').fill('8.875')
    await expect(page.getByText(/税额.*0.89/).first()).toBeVisible()
    await shot('tax')
    await click('新建分组')
    await page.getByLabel('分组名称').fill('Tea')
    await page.getByLabel('税率（%）', { exact: true }).fill('5.125')
    await page.getByLabel('批量税率').selectOption({ label: 'Tea' })
    for (const code of ['T01', 'D18'])
      await page.locator('.tax-line').filter({ hasText: code }).locator('input').check()
    await click('应用到所选 (2)')
    for (const code of ['T01', 'D18'])
      await expect(page.locator('.tax-line').filter({ hasText: code })).toContainText('5.125%')
    await click('核对变更')
    await expect(btn(page, '保存设置')).toBeDisabled()
    await page.getByLabel('操作原因').fill('门店试用')
    await page.getByLabel('演示经理批准').check()
    if (info.project.name === '1024') {
      await page.route(
        '**/api/commands',
        async (route) => {
          expect((await route.fetch()).ok()).toBe(true)
          await route.abort()
        },
        { times: 1 },
      )
      await btn(page, '保存设置').focus()
      await page.keyboard.press('Enter')
      await expect(page.getByText(/结果待查/).first()).toBeVisible()
      await page.reload()
      await click('用原命令重试')
      await expect(page.getByText(/修改门店设置已确认/)).toBeVisible()
      const snapshot = await (await page.request.get(pos.url + '/api/state')).json()
      expect(snapshot.settings.map((r: { version: number }) => r.version)).toEqual([1])
    } else await click('保存设置')
    await expect(peer.locator('header')).toContainText('松庭测试')
    await click('设置')
    await click('终端偏好')
    await click('繁體中文')
    await expect(btn(page, '門店資料')).toBeVisible()
    await click('English')
    await expect(btn(page, 'Store details')).toBeVisible()
    await click('12 h')
    await click('MM/DD/YYYY')
    await page
      .locator('.pref-options')
      .nth(1)
      .getByRole('button', { name: 'English only', exact: true })
      .click()
    await expect(page.locator('.settings-body')).toContainText(/\d\d\/\d\d\/\d{4} .* [AP]M/)
    await shot('preferences')
    await click('Close')
    await page.reload()
    await expect(btn(page, 'Settings')).toBeVisible()
    await expect(btn(peer, '设置')).toBeVisible()
    await click('Open business day')
    await click('Quick order')
    await page.getByRole('button', { name: /D12/ }).click()
    await expect(btn(page, 'Send to kitchen')).toBeVisible()
    await expect(page.locator('main')).not.toContainText('左宗鸡单点')
    await shot('english')
    await btn(peer, '设置').click()
    await btn(peer, '版本历史').click()
    await expect(peer.getByRole('dialog')).toContainText('门店试用')
    await peer.locator('.settings details summary').last().click()
    await btn(peer, '恢复为新版本').click()
    await peer.getByLabel('操作原因').fill('恢复测试')
    await peer.getByLabel('演示经理批准').check()
    await btn(peer, '保存设置').click()
    await expect(page.locator('header')).toContainText('松庭小馆')
    await expect(page.locator('header img')).toHaveCount(0)
    await expect(page.locator('main')).toContainText('$16.28')
  } finally {
    await peer.close()
    await page.close()
    await pos.close()
    await app.close()
  }
})

test('R05 R06 R09 legacy stock, English pickup and menu removal', async ({ page }, info) => {
  mkdirSync('.local/test', { recursive: true })
  const app = await createServer({ dbPath: mkdtempSync('.local/test/quality-') + '/store.sqlite' })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const click = (name: string) => btn(page, name).click()
  const match = (name: RegExp) => page.getByRole('button', { name }).click()
  const state = async () => (await app.inject('/api/state')).json()
  const command = async (data: Record<string, unknown>) => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        terminal: 'POS-01',
        commandId: crypto.randomUUID(),
        approvedBy: 'Demo Chen',
        reason: 'review',
        ...data,
      },
    })
    expect(r.json().ok, r.body).toBe(true)
  }
  try {
    const s = await state()
    const pool = s.stock.find((v: { code: string }) => v.code === 'D12').poolId
    for (const mode of ['set', 'unlimited']) {
      const version = (await state()).catalog.pools.find((v: { id: string }) => v.id === pool).version
      await command({ kind: 'adjust', pool, version, mode, amount: 0 })
      if (mode === 'set') {
        await page.goto(pos.url)
        await click('开启营业日')
        await click('快单')
        await expect(page.getByRole('button', { name: /D12/ })).toBeDisabled()
      }
    }
    await page.reload()
    await click('设置')
    await click('终端偏好')
    await click('English')
    await page
      .locator('.pref-options')
      .nth(1)
      .getByRole('button', { name: 'English only', exact: true })
      .click()
    await click('Close')
    await click('Quick order')
    await match(/D12/)
    await match(/C12/)
    await match(/Egg drop/i)
    await match(/Add to order/)
    await click('Send to kitchen')
    await click('Submit')
    await page.getByRole('navigation').getByRole('button', { name: 'Pickup', exact: true }).click()
    await expect(page.locator('.bag-lines')).toContainText(/Egg drop/i)
    await expect(page.locator('.bag-lines')).not.toContainText('蛋花')
    await expect(page.locator('main')).toContainText(/Counter.*Walk-in/)
    await page.screenshot({ path: info.outputPath('pickup-language.png') })
    const pricing = '../../packages/pricing/dist/index.js'
    const { demoMenu } = await import(pricing)
    const menu = demoMenu()
    for (const extra of [false, true]) {
      if (extra) menu.products.push({ ...menu.products[1], id: 'extra', code: 'ABC', pool: 'fresh' })
      await command({ kind: 'activate', revision: (await state()).catalog.revision, menu })
    }
    const other = await page.context().browser()!.newPage()
    try {
      await other.goto(pos.url)
      await btn(other, '菜单管理').click()
      await other.getByText('换饭模板与版本回退').click()
      await btn(other, '载入第 1 版为草稿').click()
      await btn(other, '试算与激活').click()
      await expect(other.getByRole('dialog')).toContainText(/变化 1 款.*移除 ABC/)
    } finally {
      await other.close()
    }
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
