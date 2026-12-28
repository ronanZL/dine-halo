import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'
const path = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(path)
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
test.use({ hasTouch: true })
test('R07 R11 incomplete draft and warning on unresolved legacy tax assignment', async ({
  page,
}, info) => {
  mkdirSync('.local/test', { recursive: true })
  const app = await createServer({ dbPath: mkdtempSync('.local/test/legacy-') + '/store.sqlite' })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const click = (name: string) => btn(page, name).click()
  try {
    await page.goto(pos.url)
    await click('菜单管理')
    await click('新建商品')
    await click('试算与激活')
    await page.getByLabel('操作原因').fill('稍后补全')
    await page.getByLabel('演示经理批准').check()
    await expect(btn(page, '激活此版本')).toBeDisabled()
    await click('保存草稿 · 不激活')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.reload()
    await click('菜单管理')
    await page.getByRole('button', { name: /载入已存草稿/ }).click()
    await click('试算与激活')
    await page.getByRole('button', { name: /填写菜号/ }).click()
    await expect(page.getByLabel('菜号', { exact: true })).toBeFocused()
    await page.route('**/api/state', async (route) => {
      const response = await route.fetch()
      const json = await response.json()
      json.settings[0].data.rules = [{ code: 'T01', productId: '', group: 'exempt', rate: 0 }]
      await route.fulfill({ response, json })
    })
    await page.reload()
    await expect(page.getByRole('alert').filter({ hasText: '请重新分配商品税率' })).toBeVisible()
    await click('设置')
    await expect(page.getByRole('dialog')).toContainText('请重新分配商品税率 · T01')
    await expect(btn(page, '核对变更')).toBeDisabled()
    await page.screenshot({ path: info.outputPath('legacy-tax.png') })
    await click('移除并跟随默认')
    await expect(btn(page, '核对变更')).toBeEnabled()
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
