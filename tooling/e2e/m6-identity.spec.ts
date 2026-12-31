import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test.use({ hasTouch: true, trace: 'off', screenshot: 'off' })

test('M6 A03–A05 · station access, reassignment and revocation without push', async ({
  page,
  browser,
}, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const dbPath = join(mkdtempSync(join(root, 'm6-staff-')), 'store.sqlite')
  const app = await createServer({ dbPath, store: true })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const screen = await browser.newPage({ viewport: page.viewportSize(), hasTouch: true })
  try {
    const url = pos.url + '/?store=1'
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const fill = (name: string, value: string) => page.getByLabel(name, { exact: true }).fill(value)
    const pin = async (value: string) => {
      await fill('新 PIN', value)
      await fill('确认新 PIN', value)
    }
    const approve = async (action: string) => {
      await fill('原因', '厨房轮岗')
      await fill('管理人员 PIN', '0358')
      await button(action).click()
    }
    await page.goto(url)
    await fill('姓名', '松庭店主')
    await pin('0358')
    await button('创建店主账号').click()
    await button('已安全保存').click()
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    await button('员工与设备').click()
    await button('新增员工').click()
    await fill('姓名', '林师傅')
    await page.getByLabel('岗位').selectOption('kitchen')
    await fill('授权档口', '炒锅\n炒锅')
    await page.getByRole('checkbox').uncheck()
    await pin('3814')
    await approve('确认新增')
    await expect(page.getByRole('alert')).toContainText('档口不可重复')
    await fill('授权档口', '炒锅\nSoup')
    await button('确认新增').click()
    const employee = page.getByRole('article').filter({ hasText: '林师傅' })
    await expect(employee).toContainText('炒锅')
    await page.screenshot({ path: info.outputPath('m6-staff.png') })
    await button('设备管理').click()
    await button('生成配对码').click()
    await fill('新设备名称', '后厨屏')
    await button('生成配对码').click()
    const code = await page.locator('code').innerText()
    await button('已安全保存').click()
    const unexpected = new Set<string>()
    screen.on('request', (request) => {
      const { pathname } = new URL(request.url())
      if (pathname.startsWith('/api/') && pathname !== '/api/identity') unexpected.add(pathname)
    })
    await screen.routeWebSocket('**/api/events*', () => {})
    await screen.goto(url)
    await screen.getByLabel('配对码', { exact: true }).fill(code)
    const pair = screen.getByRole('button', { name: '配对本机' })
    await pair.click()
    const login = async () => {
      await expect(screen.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible({ timeout: 12000 })
      await screen.keyboard.type('3814')
      await expect(screen.getByRole('heading', { name: '授权档口' })).toBeVisible()
      await expect(screen.getByRole('button', { name: /返回收银|新增员工|取餐交付/ })).toHaveCount(0)
    }
    await login()
    await expect(screen.getByText('炒锅', { exact: true })).toBeVisible()
    await expect(screen.getByText('Soup', { exact: true })).toBeVisible()
    await screen.screenshot({ path: info.outputPath('m6-kitchen.png') })
    await screen.getByRole('button', { name: '锁屏', exact: true }).tap()
    await expect(screen.getByText('炒锅', { exact: true })).toHaveCount(0)
    await login()
    await button('员工管理').click()
    const edit = employee.getByRole('button', { name: '编辑' })
    await edit.click()
    const stationField = page.getByRole('textbox', { name: '授权档口' })
    await expect(stationField).toHaveValue('炒锅\nSoup')
    await stationField.fill('Soup')
    await approve('编辑员工')
    await login()
    await expect(screen.getByText('炒锅', { exact: true })).toHaveCount(0)
    await expect(screen.getByText('Soup', { exact: true })).toBeVisible()
    await edit.click()
    await page.getByLabel('岗位').selectOption('expo')
    await expect(stationField).toHaveCount(0)
    await approve('编辑员工')
    await login()
    await expect(screen.getByText('全部档口', { exact: true })).toBeVisible()
    await screen.getByLabel('语言 / Language').selectOption('en')
    await expect(screen.getByText('All stations', { exact: true })).toBeVisible()
    await screen.screenshot({ path: info.outputPath('m6-expo.png') })
    await screen.getByLabel('语言 / Language').selectOption('zh')
    await button('设备管理').click()
    await page
      .getByRole('article')
      .filter({ hasText: '后厨屏' })
      .getByRole('button', { name: '撤销设备' })
      .click()
    await approve('确认撤销')
    await expect(pair).toBeVisible({ timeout: 12000 })
    await expect(screen.getByText('全部档口')).toHaveCount(0)
    expect([...unexpected]).toEqual([])
  } finally {
    await screen.close()
    await page.close()
    await pos.close()
    await app.close()
  }
})

test('M6 A01 · review with a lost reply', async ({ page }, info) => {
  const { fixture } = await import('../../apps/store-core/test/upgrade-fixture.ts')
  const { source: dbPath } = await fixture(true)
  const app = await createServer({ dbPath, store: true })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  let submissions = 0
  try {
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await page.goto(pos.url + '/?store=1')
    for (const [label, value] of [
      ['姓名', '松庭店主'],
      ['新 PIN', '0358'],
      ['确认新 PIN', '0358'],
    ] as const)
      await page.getByLabel(label, { exact: true }).fill(value)
    await click('创建店主账号')
    await click('已安全保存')
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    await click('员工与设备')
    await page.locator('summary').filter({ hasText: '升级前厨房任务' }).click()
    await expect(page.getByLabel('核实结果')).toHaveCount(1)
    await page.getByLabel('核实结果').fill('已与档口核实')
    await page.route('**/api/kitchen', async (route) => {
      if (route.request().postDataJSON().action !== 'review') return route.continue()
      submissions++
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort()
    })
    await click('确认核实')
    await click('重新核实')
    await page.locator('summary').filter({ hasText: '升级前厨房任务' }).click()
    await expect(page.getByText(/已核实.*已与档口核实/)).toBeVisible()
    await expect(page.getByLabel('核实结果')).toHaveCount(0)
    expect(submissions).toBe(1)
    await page.screenshot({ path: info.outputPath('m6-reviewed.png') })
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
