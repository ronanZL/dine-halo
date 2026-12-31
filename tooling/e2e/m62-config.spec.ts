import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test.use({ hasTouch: true, trace: 'off', screenshot: 'off' })

test('M6 B01 B02 · kitchen preview, missing station, lost publication reply', async ({ page }, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const dbPath = join(mkdtempSync(join(root, 'm62-config-')), 'store.sqlite')
  const app = await createServer({ dbPath, store: true })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.goto(pos.url + '/?store=1')
    for (const [label, value] of [
      ['姓名', '松庭店主'],
      ['新 PIN', '0358'],
      ['确认新 PIN', '0358'],
    ] as const)
      await page.getByLabel(label, { exact: true }).fill(value)
    await button('创建店主账号').click()
    await button('已安全保存').click()
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    await button('员工与设备').click()
    await button('厨房配置').tap()
    const warning = page.getByRole('spinbutton', { name: '预警（分钟）' }).first()
    const previous = await warning.inputValue()
    await warning.fill('8')
    await expect(button('发布配置')).toBeDisabled()
    await button('预演分单').click()
    await expect(button('发布配置')).toBeEnabled()
    await page.screenshot({ path: info.outputPath('m62-preview.png') })
    const ids: string[] = []
    await page.route('**/api/kitchen', async (route) => {
      const request = route.request().postDataJSON()
      if (!request.commandId) return route.continue()
      ids.push(request.commandId)
      if (ids.length > 1) return route.continue()
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort()
    })
    await button('发布配置').click()
    await button('核实原发布').click()
    await expect(page.getByText('配置已发布', { exact: true })).toBeVisible()
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
    await button('员工管理').click()
    await button('厨房配置').click()
    await expect(warning).toHaveValue('8')
    expect(previous).not.toBe('8')
    await button('删除规则').first().click()
    await button('预演分单').click()
    await expect(page.getByText('缺少路由', { exact: true }).first()).toBeVisible()
    await expect(button('发布配置')).toBeDisabled()
    await page.getByLabel('语言 / Language').selectOption('en')
    await expect(button('Publish configuration')).toBeDisabled()
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
