import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import type * as Core from '../../apps/store-core/src/server.ts'
const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test.use({ trace: 'off', screenshot: 'off', hasTouch: true })
test('M8.1 drawer double tap, deliberate repeat, interrupted receipt and report navigation', async ({
  page,
}, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const app = await createServer({
    store: true,
    simulation: true,
    dbPath: join(mkdtempSync(join(root, 'drawer-')), 'm7', 'store.sqlite'),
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
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const input = (name: string) => page.getByLabel(name, { exact: true })
    await page.route('**/api/state', async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          kitchenAlerts: { warning: 0, overdue: 6, notices: 1, printing: 2 },
        },
      })
    })
    await button('开启营业日').click()
    const language = page.getByLabel('语言 / Language')
    await language.selectOption('en')
    await expect(button('Cash drawer')).toBeVisible()
    await language.selectOption('tw')
    await expect(button('錢箱')).toBeVisible()
    await language.selectOption('zh')
    await button('设置').click()
    await page.screenshot({ path: info.outputPath('settings.png') })
    const storeName = page.getByLabel('中文店名', { exact: true })
    await storeName.fill('临时名称')
    await button('返回收银').click()
    await button('继续编辑').click()
    await expect(storeName).toHaveValue('临时名称')
    await button('支付设置').click()
    await button('放弃修改').click()
    await expect(page.getByLabel('刷卡机编号')).toBeVisible()
    await expect(button('返回设置')).toHaveCount(0)
    await button('本机偏好').click()
    await button('设备管理').click()
    await expect(button('返回设置')).toHaveCount(0)
    await expect(button('设备管理')).toHaveAttribute('aria-pressed', 'true')
    await expect(button('设备设置')).toBeVisible()
    await button('钱箱管理').click()
    await input('钱箱名称').fill('临时钱箱')
    await button('成本设置').click()
    await button('继续编辑').click()
    await expect(input('钱箱名称')).toHaveValue('临时钱箱')
    await button('成本设置').click()
    await button('放弃修改').click()
    await expect(button('成本标准')).toBeVisible()
    await button('钱箱管理').click()
    await input('默认备用金').fill('85')
    await button('系统维护').click()
    await button('保存修改').click()
    await expect(page.getByRole('status').filter({ hasText: '已登记 · 钱箱配置' })).toBeVisible()
    for (const label of ['打印任务', '厨房配置', '云端连接', '系统维护', '版本历史', '操作记录']) {
      await button(label).click()
      await expect(button(label)).toHaveAttribute('aria-pressed', 'true')
      await expect(button('返回设置')).toHaveCount(0)
    }
    await button('营业设置').click()
    await expect(button('开业设置')).toBeVisible()
    for (const lang of ['zh', 'en', 'tw']) {
      await language.selectOption(lang)
      const schedule = page.locator('.settings-body .m8-options button')
      const approval = page.locator('.settings-body > label').first()
      await expect(schedule).toBeVisible()
      await expect(approval.locator('select')).toBeVisible()
      if (lang === 'zh') await page.screenshot({ path: info.outputPath('business-settings.png') })
      const openingBox = (await schedule.boundingBox())!
      const approvalBox = (await approval.boundingBox())!
      expect(approvalBox.y - openingBox.y - openingBox.height).toBeGreaterThanOrEqual(8)
      await schedule.click({ trial: true })
      await approval.locator('select').click({ trial: true })
    }
    await language.selectOption('zh')
    await button('返回收银').click()
    await button('员工与设备').click()
    await expect(button('员工管理')).toHaveAttribute('aria-pressed', 'true')
    await button('设备管理').click()
    await page.screenshot({ path: info.outputPath('devices.png') })
    await button('返回收银').click()
    await button('钱箱').tap()
    await expect(button('运营')).toHaveCount(0)
    await language.selectOption('en')
    await expect(button('Open shift')).toBeVisible()
    await expect(button('Refresh')).toBeVisible()
    await expect(button('Entries')).toBeVisible()
    await page.screenshot({ path: info.outputPath('english.png') })
    await language.selectOption('zh')
    await button('开班').click()
    await expect(input('钱箱名称')).toHaveCount(0)
    await expect(input('实际备用金')).toHaveValue('85')
    await input('实际备用金').fill('100')
    await button('确认开班').click()
    const balance = page.locator('.m8-balance strong')
    await expect(balance).toHaveText('$100.00')
    await expect(button('开班')).toHaveCount(0)
    await expect(button('新增钱箱')).toHaveCount(0)
    await expect(button('交班')).toBeVisible()
    let deposits = 0,
      drop = false
    await page.route('**/api/m8', async (route) => {
      const request = route.request().postDataJSON()
      if (request.action === 'deposit') {
        deposits++
        if (drop) {
          drop = false
          await route.fetch()
          await route.abort()
          return
        }
      }
      await route.continue()
    })
    async function deposit(amount: string) {
      await button('存入').click()
      await expect(input('金额')).toHaveValue('')
      await input('金额').fill(amount)
      await input('原因').fill('补充零钱')
      await button('核对存入').click()
    }
    await deposit('1.25')
    await button('确认存入').evaluate((b: HTMLButtonElement) => {
      b.click()
      b.click()
    })
    await expect(balance).toHaveText('$101.25')
    expect(deposits).toBe(1)
    await expect(button('确认存入')).toHaveCount(0)
    await deposit('1.25')
    await button('确认存入').click()
    await expect(button('仍要登记')).toBeVisible()
    await expect(balance).toHaveText('$101.25')
    await button('仍要登记').click()
    await expect(balance).toHaveText('$102.50')
    await deposit('2')
    drop = true
    await button('确认存入').click()
    await expect(button('核对原操作')).toBeVisible()
    const count = deposits
    await button('核对原操作').click()
    await expect(button('核对原操作')).toHaveCount(0)
    await expect(balance).toHaveText('$104.50')
    expect(deposits).toBe(count)
    await expect(page.locator('.m8-breakdown')).toContainText('其他收支 $4.50')
    await page.screenshot({ path: info.outputPath('drawer.png') })
    await button('支出').click()
    await input('金额').fill('2')
    await input('原因').fill('采购纸袋')
    await expect(button('包装费')).toHaveCount(0)
    await input('支出分类').selectOption('packaging')
    await button('核对支出').click()
    await expect(page.locator('.m8-panel')).toContainText('包装耗材')
    await button('确认支出').evaluate((b: HTMLButtonElement) => {
      b.click()
      b.click()
    })
    await expect(balance).toHaveText('$102.50')
    await expect(page.locator('.m8-list > div')).toHaveCount(5)
    await button('支出').click()
    await expect(input('金额')).toHaveValue('')
    await expect(input('原因')).toHaveValue('')
    await page.locator('.m8-panel').getByRole('button', { name: '关闭' }).click()
    const paper = page.locator('.m8-list > div').filter({ hasText: '采购纸袋' })
    await expect(paper).toContainText('包装耗材')
    await paper.getByRole('button', { name: '冲正' }).click()
    await input('原因').fill('登记错误')
    await button('核对冲正').click()
    await button('确认冲正').click()
    await expect(button('取消批准')).toBeVisible()
    await expect(page.locator('.m8-panel')).toBeHidden()
    await button('取消批准').click()
    await expect(balance).toHaveText('$102.50')
    await expect(page.locator('.m8-panel')).toContainText('登记错误')
    await button('确认冲正').click()
    await expect(page.getByRole('group', { name: '请输入经理 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    await button('验证身份').click()
    await button('批准并执行').click()
    await expect(balance).toHaveText('$104.50')
    await expect(page.locator('.m8-list > div')).toHaveCount(6)
    await expect(paper.getByRole('button', { name: '冲正' })).toHaveCount(0)
    await button('登记开箱').click()
    await button('整理现金').click()
    await button('核对登记开箱').click()
    await button('确认登记开箱').click()
    await input('流水类型').selectOption('drawer')
    await expect(page.locator('.m8-list > div')).toHaveCount(1)
    await expect(page.locator('.m8-list')).toContainText('整理现金')
    await input('流水类型').selectOption('all')
    await expect(balance).toHaveText('$104.50')
    await button('支出').click()
    await input('原因').fill('保留录入')
    await input('支出分类').selectOption('cleaning')
    await input('金额').fill('1')
    await button('核对支出').click()
    await button('确认支出').click()
    await expect(balance).toHaveText('$103.50')
    await expect(button('预警 0')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('m85-drawer.png') })
    for (const [label, value] of [
      ['超时 6', 'overdue'],
      ['改退 1', 'notices'],
      ['查看厨房', 'all'],
    ] as const) {
      await button(label).click()
      await expect(input('显示状态')).toHaveValue(value)
      await button('返回收银').click()
      await expect(balance).toHaveText('$103.50')
    }
    await button('打印异常 2').click()
    await expect(button('异常待核实')).toHaveAttribute('aria-pressed', 'true')
    await button('返回收银').click()
    await button('营业').click()
    await button('班次报告').click()
    await expect(page.getByRole('heading', { name: '班次报告', exact: true }).first()).toBeVisible()
    await button('日结管理').click()
    await expect(page.getByText('日结检查', { exact: true })).toBeVisible()
    await button('设置').click()
    await button('钱箱管理').click()
    await expect(button('保存钱箱配置')).toBeDisabled()
  } finally {
    await page.close()
    await app.close()
  }
})
