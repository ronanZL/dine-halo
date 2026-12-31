import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test as base, expect, type Page } from '@playwright/test'
import type * as Core from '../../apps/store-core/src/server.ts'
import { confirmTable } from './dining.ts'
const compiled = '../../apps/store-core/dist/server.js'
import { previousMerchant } from '../testing/legacy.ts'
const core: typeof Core = await import(compiled)
const createServer = previousMerchant(core.createServer)
const pin = '0358'

function terminal(page: Page) {
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  const pad = page.getByRole('group', { name: '请输入员工 PIN' })
  const tile = (table: string) =>
    page.locator('.table-tile').filter({ has: page.locator('.table-id', { hasText: table }) })
  async function login() {
    await expect(pad).toBeVisible()
    await page.keyboard.type(pin)
    await expect(button('员工与设备')).toBeVisible()
  }
  const click = (name: string | RegExp) => button(name).click({ timeout: 6000 })
  async function seat(id: string) {
    await expect(tile(id)).toContainText('空闲')
    await tile(id).tap()
    await confirmTable(page, 2)
    await expect(button(/C12/)).toBeVisible()
  }
  return { button, pad, login, click, seat, tile }
}

const test = base.extend<{ station: ReturnType<typeof terminal> }>({
  station: async ({ page }, use) => {
    const root = join(process.cwd(), '.local', 'test')
    mkdirSync(root, { recursive: true })
    const dir = mkdtempSync(join(root, 'm54-lock-'))
    const accounts = await createServer({
      dbPath: join(dir, 'store.sqlite'),
      store: true,
      webRoot: join(process.cwd(), 'apps/pos/dist'),
    })
    const target = await accounts.listen({ host: '127.0.0.1', port: 0 })
    try {
      const identity = async (body: object, token = '') => {
        const response = await page.request.post(target + '/api/identity', {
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
      await identity({ action: 'setup', name: '周店主', newPin: pin, confirm: pin })
      const admin = await identity({ action: 'login', pin })
      await identity(
        {
          action: 'setDevice',
          deviceId: admin.session.deviceId,
          name: '大厅点单机',
          adminPin: pin,
          reason: '晚餐测试',
          seconds: 60,
          policy: {
            home: 'floor',
            mode: 'complete',
            allowContinue: true,
            events: ['send', 'firePortion', 'saveExit', 'moveTable', 'mergeTables', 'cash', 'pickup'],
          },
        },
        admin.token,
      )
      await identity({ action: 'logout' }, admin.token)
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.name))
      await page.goto(target)
      await expect(page).toHaveURL(target + '/?store=1')
      const station = terminal(page)
      await station.login()
      await station.click('开启营业日')
      await expect(station.tile('A03')).toContainText('空闲')
      await use(station)
      expect(errors).toEqual([])
    } finally {
      await page.close()
      await accounts.close()
    }
  },
})
test.use({ trace: 'off', screenshot: 'off', hasTouch: true })

test('M5 A08 · viewing does not grant clipboard access and failed copies require a fresh approval', async ({
  station,
  page,
}) => {
  const { click, button } = station
  await click('快单')
  await click(/自取 Pick Up/)
  await page.getByLabel('取餐名', { exact: true }).fill('小林')
  await page.getByLabel(/电话（选填/).fill('2125550138')
  await click('15 分钟')
  await click('保存预约资料')
  await click(/D12/)
  await click('提交厨房')
  await click('送厨并继续')
  await click('取餐')
  await click('联系顾客')
  const approve = async () => {
    await expect(page.getByRole('group', { name: '请输入经理 PIN' })).toBeVisible()
    await page.keyboard.type(pin)
    await click('验证身份')
    await click('批准并执行')
  }
  const snapshot = page.waitForResponse((r) => r.url().endsWith('/api/state') && r.status() === 200)
  await click('查看完整号码')
  await approve()
  const phone = page.getByText('2125550138', { exact: true })
  await expect(phone).toBeVisible()
  expect((await (await snapshot).text()).includes('2125550138')).toBe(false)
  await expect(phone).toHaveCSS('user-select', 'none')
  expect(
    await phone.evaluate((el) =>
      el.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true })),
    ),
  ).toBe(false)
  await page.evaluate(
    () =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw Error('denied')
          },
        },
      }) && true,
  )
  await click('复制号码')
  await approve()
  await expect(page.getByText('复制失败，请重新申请复制')).toBeVisible()
  await click('复制号码')
  await expect(button('验证身份')).toBeVisible()
  await click('取消批准')
  await click('返回')
  await click('联系顾客')
  await click('查看完整号码')
  await approve()
  await expect(phone).toBeVisible()
  await page.keyboard.press('F12')
  await expect(station.pad).toBeVisible()
  await expect(page.locator('body')).not.toContainText('2125550138')
  await station.login()
  await expect(button('联系顾客')).toBeVisible()
  await expect(page.locator('body')).not.toContainText('2125550138')
  await click('联系顾客')
  await expect(button('复制号码')).toHaveCount(0)
  await click('查看完整号码')
  await expect(button('验证身份')).toBeVisible()
  await click('取消批准')
})

test('M5 I05 L01 · hold stays open, immediate fire locks, re-entry shows the fired portion', async ({
  station,
}) => {
  const { button, pad, login, click, seat, tile } = station
  await seat('A03')
  await click(/C12/)
  await click(/蛋花汤/)
  await click(/加入订单.*12.95/)
  await click('编辑第 1 份')
  await click('暂缓送厨')
  await expect(button('恢复第 1 份')).toBeVisible()
  await expect(pad).toHaveCount(0)
  await click('立即叫起第 1 份')
  await click('确认叫起')
  await login()
  await tile('A03').tap()
  await expect(button('现金结账')).toBeEnabled()
  await expect(button('恢复第 1 份')).toHaveCount(0)
})

test('M5 I05 · transfer and merge each lock after a committed change', async ({ station, page }) => {
  const { button, login, click, seat, tile } = station
  await seat('A03')
  await click('保存并退出')
  await login()
  await button('转桌').press('Enter')
  await page.getByLabel('原桌台', { exact: true }).selectOption('A03')
  await page.getByLabel('目标桌台', { exact: true }).selectOption('A06')
  await click('确认转桌')
  await login()
  await expect(tile('A03')).toContainText('空闲')
  await expect(tile('A06')).not.toContainText('空闲')
  await seat('A05')
  await click('保存并退出')
  await login()
  await button('合桌').press('Enter')
  await page.getByLabel('主桌', { exact: true }).selectOption('A06')
  await page.getByLabel('关联桌', { exact: true }).selectOption('A05')
  await expect(page.getByLabel('统一负责人', { exact: true })).toContainText('周店主')
  await click('确认合桌')
  await login()
  for (const id of ['A06', 'A05']) await expect(tile(id)).toContainText('合桌 A06 / A05')
})

test('M5 I05 · preparing a paid pickup keeps the current cashier, final handoff locks', async ({
  station,
  page,
}) => {
  const { button, pad, login, click } = station
  await click('快单')
  await click(/自取 Pick Up/)
  await page.getByLabel('取餐名', { exact: true }).fill('小林')
  await click('15 分钟')
  await click('保存预约资料')
  await click(/D12/)
  await click('提交厨房')
  await click('送厨并继续')
  await click('现金结账')
  await click('正好')
  await click('确认收款')
  await click('确认找零并锁屏')
  await login()
  await click('员工与设备')
  await click('进入厨显')
  await click('完成制作')
  await expect(button('召回')).toBeVisible()
  await click('出餐核对')
  await click('确认核对')
  await expect(button('撤销核对')).toBeVisible()
  await click('返回收银')
  await click('取餐')
  await click('标记备好')
  await click('确认备好')
  await expect(button('确认交付')).toBeEnabled()
  await expect(pad).toHaveCount(0)
  await click('确认交付')
  await click('确认已取餐')
  await login()
  await click('取餐')
  await expect(page.getByLabel('搜索取餐')).toBeVisible()
  await expect(page.locator('.pickup-card')).toHaveCount(0)
})
