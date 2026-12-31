import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test as base, expect, type Page } from '@playwright/test'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'
import { confirmTable } from './dining.ts'
const compiled = '../../apps/store-core/dist/server.js'
import { previousMerchant } from '../testing/legacy.ts'
const core: typeof Core = await import(compiled)
const createServer = previousMerchant(core.createServer)

const test = base.extend<{ station: string }>({
  station: async ({ page }, use) => {
    const root = join(process.cwd(), '.local', 'test')
    mkdirSync(root, { recursive: true })
    const dir = mkdtempSync(join(root, 'store-lock-'))
    const accounts = await createServer({ dbPath: join(dir, 'store.sqlite'), store: true })
    const target = await accounts.listen({ host: '127.0.0.1', port: 0 })
    const pos = await serve(target)
    try {
      const identity = async (body: object, token = '') => {
        const response = await page.request.post(pos.url + '/api/identity', {
          headers: {
            'X-Command-Id': randomUUID(),
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
          },
          data: { v: 1, ...body },
        })
        const result = await response.json()
        expect(result.ok).toBe(true)
        return result
      }
      await identity({ action: 'setup', name: '周店主', newPin: '0358', confirm: '0358' })
      const admin = await identity({ action: 'login', pin: '0358' })
      for (const [name, role, pin] of [
        ['吴小松', 'server', '3850'],
        ['陈小林', 'cashier', '3851'],
      ]) {
        await identity(
          {
            action: 'create',
            name,
            role,
            newPin: pin,
            confirm: pin,
            adminPin: '0358',
            temporary: false,
            reason: '测试',
          },
          admin.token,
        )
      }
      await identity({ action: 'logout' }, admin.token)
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.name))
      const url = pos.url + '/?store=1'
      await page.goto(url)
      await use(url)
      expect(errors).toEqual([])
    } finally {
      await page.close()
      await pos.close()
      await accounts.close()
    }
  },
})
test.use({ trace: 'off', screenshot: 'off', hasTouch: true })
function terminal(page: Page) {
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  const pad = page.getByRole('group', { name: '请输入员工 PIN' })
  async function login(value: string) {
    await expect(pad).toBeVisible()
    await page.keyboard.type(value)
    await expect(button('员工与设备').or(page.getByRole('dialog')).first()).toBeVisible()
  }
  return { button, pad, login }
}

test('M5 I05 A01 · a private dish follows its operator and never follows a closed table', async ({
  page,
  station,
}) => {
  const { button, login } = terminal(page)
  await expect(page).toHaveURL(station)
  await login('0358')
  await button('开启营业日').click()
  await expect(button(/A03/)).toContainText('空闲')
  await button('员工与设备').click()
  await button('返回收银').click()
  await button(/A03/).click()
  await confirmTable(page, 2)
  await button(/C12/).click()
  await button(/酸辣汤/).click()
  await button(/炒饭/).click()
  await page.keyboard.press('F12')
  await login('0358')
  await expect(button(/加入订单.*14.45/)).toBeEnabled()
  await page.keyboard.press('F12')
  await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
  const projection = page.waitForResponse((r) => r.url().endsWith('/api/state') && r.status() === 200)
  await login('3850')
  const snapshot = await (await projection).json()
  expect(snapshot.audit).toEqual([])
  expect(snapshot.settings).toBeUndefined()
  expect(snapshot.capabilities.quickOrders).toBe(false)
  await expect(button('查看营业报表')).toHaveCount(0)
  await expect(button(/A03/)).toBeVisible()
  await expect(button('菜单管理')).toHaveCount(0)
  await expect(button('审计')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await button(/吴小松/).tap()
  await login('0358')
  await expect(button(/加入订单.*14.45/)).toBeEnabled()
  await page.keyboard.press('F12')
  await login('3850')
  await button(/A03/).click()
  await button(/C12/).click()
  await button(/蛋花汤/).click()
  await button(/加入订单.*12.95/).click()
  await button('提交厨房').click()
  await button('确认提交').click()
  await expect(button('查看厨房任务')).toBeVisible()
  await page.keyboard.press('F12')
  await login('0358')
  await button('继续编辑').click()
  await expect(button(/加入订单.*14.45/)).toBeEnabled()
  await page.keyboard.press('F12')
  await login('3851')
  await button(/A03/).click()
  await button('现金结账').click()
  await button('正好').click()
  await button('确认收款').click()
  await expect(page.getByRole('status')).toContainText('找零 $0.00')
  await page.keyboard.press('F12')
  await login('0358')
  await expect(button(/A03/)).toContainText('待清台')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('M5 D02 D03 D04 · pair, customize local policy, cancel and revoke', async ({
  page,
  station,
  browser,
}, info) => {
  const { button, login } = terminal(page)
  await login('0358')
  await button('员工与设备').click()
  await button('设备管理').click()
  async function issue() {
    await button('生成配对码').click()
    await page.getByLabel('新设备名称').fill('大厅副机')
    await button('生成配对码').click()
    return page.locator('code').innerText()
  }
  await issue()
  await button('取消配对码').click()
  await expect(page.locator('code')).toHaveCount(0)
  const code = await issue()
  await button('已安全保存').click()
  const secondary = await browser.newContext({ viewport: page.viewportSize() })
  try {
    const other = await secondary.newPage()
    await other.goto(station)
    await expect(other.getByText(/员工与设备.*设备管理.*生成配对码/)).toBeVisible()
    await expect(other.getByRole('button', { name: '配对本机' })).toBeInViewport({ ratio: 1 })
    await other.screenshot({ path: info.outputPath('pair-help.png') })
    await other.getByLabel('语言 / Language').selectOption('en')
    await expect(other.getByText(/Staff & devices.*Devices.*Issue pairing code/)).toBeVisible()
    await other.getByLabel('语言 / Language').selectOption('zh')
    await other.getByLabel('配对码', { exact: true }).fill(code)
    const b = terminal(other)
    await b.button('配对本机').click()
    await b.login('3850')
    const device = page.getByRole('article').filter({ hasText: '大厅副机' })
    await expect(device).toBeVisible({ timeout: 12000 })
    await expect(device).toContainText(/最近活跃 · \d/)
    await expect(device).toContainText(/配对有效期至 · \d/)
    await page.screenshot({ path: info.outputPath('devices.png') })
    await device.getByRole('button', { name: '设备设置' }).click()
    await page.getByLabel('默认首页').selectOption('pickup')
    await button('恢复默认').click()
    await expect(page.getByLabel('空闲锁屏')).toHaveValue('120')
    await page.getByLabel('原因').fill('取餐台测试')
    await page.getByLabel('管理人员 PIN').fill('0358')
    await button('保存设备设置').click()
    await expect(device).toContainText('取餐台')
    await device.getByRole('button', { name: '撤销设备' }).click()
    await page.getByLabel('原因').fill('不再使用')
    await page.getByLabel('管理人员 PIN').fill('0358')
    await button('确认撤销').click()
    await expect(device).toContainText('已撤销')
    await expect(device).not.toContainText('配对有效期至')
    await expect(b.button('配对本机')).toBeVisible({ timeout: 15000 })
  } finally {
    await secondary.close()
  }
})
test('M5 I05 · explicit continue bypasses one send, payment waits for change confirmation', async ({
  page,
  station,
}) => {
  const { login, button, pad } = terminal(page)
  await expect(page).toHaveURL(station)
  await login('0358')
  await button('设置').click()
  await button('设备管理').click()
  await button('设备设置').click()
  await page.getByLabel('默认首页').selectOption('floor')
  await button('恢复默认').click()
  await expect(page.getByLabel('空闲锁屏')).toHaveValue('60')
  await page.getByLabel('原因').fill('堂食服务测试')
  await page.getByLabel('管理人员 PIN').fill('0358')
  await button('保存设备设置').click()
  await expect(button('设备设置')).toBeVisible()
  await button('返回收银').click()
  await button('开启营业日').click()
  await expect(button(/A03/)).toContainText('空闲')
  await button(/A03/).click()
  await confirmTable(page, 2)
  await button('保存并退出').click()
  await expect(pad).toBeVisible()
  await login('0358')
  await button(/A03/).click()
  for (const action of ['送厨并继续', '确认提交']) {
    await button(/C12/).click()
    await button(/蛋花汤/).click()
    await button(/加入订单.*12.95/).click()
    await button('提交厨房').click()
    await button(action).click()
  }
  await expect(pad).toBeVisible()
  await login('3851')
  await button(/A03/).click()
  await button('现金结账').click()
  await button('正好').click()
  await button('确认收款').click()
  await expect(page.getByRole('heading', { name: /请确认找零/ })).toContainText('$0.00')
  await button('确认找零并锁屏').click()
  await expect(pad).toBeVisible()
})

test('M5 A04 A10 · same-terminal discount requires fresh verification, cancel has no side effects', async ({
  page,
  station,
}, info) => {
  const { button, login } = terminal(page)
  await expect(page).toHaveURL(station)
  await login('0358')
  await button('开启营业日').click()
  await expect(button(/A03/)).toContainText('空闲')
  await button(/A03/).click()
  await confirmTable(page, 2)
  await button(/C12/).click()
  await button(/蛋花汤/).click()
  await button(/加入订单.*12.95/).click()
  await button('提交厨房').click()
  await button('确认提交').click()
  await expect(button('查看厨房任务')).toBeVisible()
  await page.keyboard.press('F12')
  await login('3850')
  await button(/A03/).click()
  await button('优惠').click()
  await expect(page.getByText('演示经理批准')).toHaveCount(0)
  await page.getByLabel('优惠值').fill('100')
  await page.getByLabel('操作原因').fill('服务补偿')
  const decisions: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/api/commands') && r.postDataJSON().kind === 'discount')
      decisions.push(r.headers()['x-approval-id'] ? 'approved' : 'missing')
  })
  const verify = async () => {
    await expect(page.getByRole('group', { name: '请输入经理 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    await button('验证身份').click()
    await expect(button('批准并执行')).toBeEnabled()
  }
  await button('确认优惠').click()
  await verify()
  await expect(page.getByRole('dialog').last()).toContainText('服务补偿')
  await expect(page.getByRole('dialog').last()).toContainText('吴小松')
  await page.screenshot({ path: info.outputPath('manager-review.png') })
  await button('取消批准').click()
  await expect(button('确认优惠')).toBeEnabled()
  expect(decisions).toEqual([])
  await button('确认优惠').click()
  await verify()
  await button('批准并执行').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(/吴小松/)).toBeVisible()
  expect(decisions).toEqual(['approved'])
})

test('M5 A03 A09 · owner must reverify settings and can trace the change', async ({ page, station }) => {
  const { login, button } = terminal(page)
  await expect(page).toHaveURL(station)
  await login('0358')
  await button('设置').click()
  await button('营业设置').click()
  const mode = page.getByLabel('改退菜审批模式')
  await mode.selectOption('strict')
  await button('核对变更').click()
  await page.getByLabel('操作原因').fill('周末改退复核')
  await button('保存设置').click()
  await expect(page.getByRole('group', { name: '请输入经理 PIN' })).toBeVisible()
  await page.keyboard.type('3850')
  await button('验证身份').click()
  await expect(page.getByText(/验证未通过/)).toBeVisible()
  await expect(button('批准并执行')).toHaveCount(0)
  await page.keyboard.type('0358')
  await button('验证身份').click()
  await button('批准并执行').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await button('设置').click()
  await button('营业设置').click()
  await expect(mode).toHaveValue('strict')
  await button('返回收银').click()
  await button('审计').click()
  await page.getByLabel('结果').selectOption('success')
  await button('查询').click()
  await expect(page.getByText(/周末改退复核/).first()).toBeVisible()
})
test('M5 I05 · language follows the terminal through manual lock, login and reload', async ({
  page,
  station,
}) => {
  const { button, login, pad } = terminal(page)
  await expect(page).toHaveURL(station)
  await login('0358')
  await button(/周店主/).click()
  await expect(pad).toBeVisible()
  await expect.soft(page.getByRole('alert')).toHaveCount(0, { timeout: 600 })
  await page.getByLabel('语言 / Language').selectOption('en')
  const englishPad = page.getByRole('group', { name: 'Enter staff PIN' })
  await englishPad.focus()
  await page.keyboard.type('0358')
  await expect(button('Staff & devices')).toBeVisible({ timeout: 3000 })
  await page.reload()
  await expect(englishPad).toBeVisible()
  await page.keyboard.type('4952')
  await expect(page.getByRole('alert')).toContainText('Invalid PIN. Try again.')
  await page.keyboard.type('0358')
  await button('Settings').click()
  await button('Local preferences').click()
  await button('简体中文').click()
  await page.keyboard.press('F12')
  await expect(pad).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})
