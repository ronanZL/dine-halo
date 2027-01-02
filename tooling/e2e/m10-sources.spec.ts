import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import type * as Core from '../../apps/store-core/src/server.ts'
const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test.use({ trace: 'off', screenshot: 'off', hasTouch: true })
test('M10-03 M10-04 platform acceptance and isolated payment record', async ({ page }, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const app = await createServer({
    dbPath: join(mkdtempSync(join(root, 'm10-')), 'store.sqlite'),
    store: true,
    webRoot: join(process.cwd(), 'apps/pos/dist'),
  })
  try {
    const target = await app.listen({ host: '127.0.0.1', port: 0 })
    const setup = await page.request.post(target + '/api/identity', {
      headers: { 'x-command-id': randomUUID() },
      data: { v: 1, action: 'setup', name: '周店主', newPin: '0358', confirm: '0358' },
    })
    expect(setup.ok()).toBe(true)
    await page.goto(target)
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('开启营业日').click()
    await button('订单').click()
    await button('平台订单').tap()
    await page.getByText('手录平台已付单').click()
    for (const [name, value] of [
      ['平台代码', 'SAMPLE'],
      ['外部单号', 'TEST13'],
      ['外部实付 $', '18'],
      ['付款凭据编号', 'TEST-1'],
    ] as const)
      await page.getByLabel(name, { exact: true }).fill(value)
    await button('登记来单').click()
    await expect(page.locator('.m10 [role=status]')).toContainText('已登记来单')
    await expect(page.getByLabel('外部单号', { exact: true })).toHaveValue('')
    await expect(button('映射餐品')).toBeVisible()
    for (const [name, value] of [
      ['平台代码', 'SAMPLE'],
      ['外部单号', 'TEST13'],
      ['外部实付 $', '18'],
      ['付款凭据编号', 'TEST-1'],
    ] as const)
      await page.getByLabel(name, { exact: true }).fill(value)
    await button('登记来单').click()
    await expect(page.locator('.m10 [role=status]')).toContainText('该平台单已登记')
    await expect(button('映射餐品')).toHaveCount(1)
    await page.getByLabel('外部实付 $', { exact: true }).fill('19')
    await page.getByLabel('平台代码', { exact: true }).fill('SAMPLE')
    await page.getByLabel('外部单号', { exact: true }).fill('TEST13')
    await page.getByLabel('付款凭据编号', { exact: true }).fill('TEST-1')
    await button('登记来单').click()
    await expect(page.locator('.m10 [role=status]')).toContainText('金额或凭据不同')
    await expect(button('映射餐品')).toHaveCount(1)
    await button('映射餐品').click()
    await page.locator('.m10 article form select').first().selectOption('C12')
    await button('加入一份').click()
    await page.locator('.ops-panel').evaluate((panel) => {
      panel.scrollTop = panel.scrollHeight
    })
    await button('接单并送厨').click()
    await expect(page.locator('.m10 [role=status]')).toContainText('请核对商品')
    await expect(page.locator('.m10 [role=status]')).toBeInViewport()
    await page.getByLabel(/如有差额/).fill('顾客已核对')
    await button('接单并送厨').click()
    await expect(page.locator('.m10 article').filter({ hasText: '外部已付 $18.00' })).toHaveCount(1)
    await page.screenshot({ path: info.outputPath('m10-queue.png') })
    await button('订单').click()
    await button('收款记录').click()
    await expect(page.getByText('平台已付 · $18.00')).toBeVisible()
  } finally {
    await page.close()
    await app.close()
  }
})
