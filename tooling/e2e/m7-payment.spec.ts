import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import type * as Core from '../../apps/store-core/src/server.ts'
import { confirmTable } from './dining.ts'
const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test.use({ hasTouch: true, trace: 'off', screenshot: 'off' })

test('M7 A01 F02 T01 T03 P02 R03 S02 S03 · mixed tender, unresolved charge and cash tip', async ({
  page,
}, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const app = await createServer({
    dbPath: join(mkdtempSync(join(root, 'payment-')), 'm7', 'store.sqlite'),
    simulation: true,
    store: true,
    webRoot: join(process.cwd(), 'apps/pos/dist'),
  })
  const target = await app.listen({ host: '127.0.0.1', port: 0 })
  try {
    const setup = await page.request.post(target + '/api/identity', {
      headers: { 'x-command-id': randomUUID() },
      data: { v: 1, action: 'setup', name: '周店主', newPin: '0358', confirm: '0358' },
    })
    expect(setup.ok()).toBe(true)
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' })
    const field = (name: string) => page.getByLabel(name, { exact: true })
    await page.goto(target)
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    await button('开启营业日').click()
    await button('模拟支付').tap()
    await field('刷卡机编号').fill('SIM-1')
    await button('绑定本机').click()
    await expect(page.getByRole('dialog')).toContainText('SIM-1')
    await button('关闭').click()
    await button(/A03/).click()
    await confirmTable(page, 2)
    await button(/C12/).click()
    await button(/蛋花汤/).click()
    await button(/加入订单.*12.95/).click()
    await button('提交厨房').click()
    await button('确认提交').click()
    await expect(button('查看厨房任务')).toBeVisible()
    await button('混合收款').tap()
    await button('部分付款').click()
    await field('本金 1').fill('15')
    await field('交入现金').fill('20')
    await expect(button('确认收现')).toBeDisabled()
    await field('本金 1').fill('10')
    await field('现金小费').fill('1')
    await expect(page.locator('.m7-change')).toHaveText('$9.00')
    await button('确认收现').click()
    await expect(page.locator('.m7-check')).toContainText('可收 $2.95')
    await button('模拟刷卡').click()
    await page.getByRole('combobox', { name: '模拟渠道结果' }).selectOption('timeout')
    await page.screenshot({ path: info.outputPath('m7-payment.png') })
    await button('确认刷卡').click()
    await expect(page.locator('.m7-check')).toContainText('可收 $0.00')
    await expect(button('确认刷卡')).toBeDisabled()
    await button('关闭').click()
    await button('模拟支付').click()
    await expect(page.locator('.m7-op').filter({ hasText: '待查' })).toHaveCount(1)
    await page.screenshot({ path: info.outputPath('m7-review.png') })
    async function approve() {
      await expect(page.getByRole('group', { name: '请输入经理 PIN' })).toBeVisible()
      await page.keyboard.type('0358')
      await button('验证身份').click()
      await button('批准并执行').click()
    }
    await field('操作原因').fill('核对模拟渠道')
    await button('模拟查单成功').click()
    await approve()
    await button('补小费').click()
    await field('小费总额').fill('1.05')
    await page.getByRole('combobox', { name: '模拟渠道结果' }).selectOption('late')
    await button('确认 · 小费').tap()
    const charge = page.locator('.m7-op').filter({ hasText: '模拟卡款 · 收款' })
    await expect(charge).toContainText('当前净收 $4.00', { timeout: 12000 })
    await charge.getByRole('button', { name: '退款', exact: true }).click()
    await page.getByLabel(/^退本金/).fill('3')
    await field('操作原因').fill('按原款部分退款')
    await expect(button('确认 · 退款')).toBeDisabled()
    await page.getByLabel(/^退本金/).fill('0.25')
    await button('确认 · 退款').click()
    await approve()
    await expect(charge).toContainText('当前净收 $3.75', { timeout: 12000 })
    await expect(button('修改小费')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('m7-adjustment.png') })
  } finally {
    await page.close()
    await app.close()
  }
})
