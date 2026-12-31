import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { test as base, expect } from '@playwright/test'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)

const test = base.extend<{
  identity: { url: string; restart: () => Promise<void> }
}>({
  identity: async ({ page }, use) => {
    const root = join(process.cwd(), '.local', 'test')
    mkdirSync(root, { recursive: true })
    const dbPath = join(mkdtempSync(join(root, 'm5-accounts-')), 'store.sqlite')
    const host = '127.0.0.1'
    let app = await createServer({ dbPath, identityOnly: true })
    try {
      const target = await app.listen({ host, port: 0 })
      const pos = await serve(target)
      try {
        const url = pos.url + '/?identity=1'
        const restart = async () => {
          await app.close()
          app = await createServer({ dbPath, identityOnly: true })
          await app.listen({ host, port: Number(new URL(target).port) })
          await page.reload()
        }
        const unexpected = new Set<string>()
        page.on('request', (req) => {
          const { pathname } = new URL(req.url())
          if (pathname.startsWith('/api/') && pathname !== '/api/identity') unexpected.add(pathname)
        })
        page.on('websocket', (ws) => unexpected.add(new URL(ws.url()).pathname))
        await page.goto(url)
        await use({ url, restart })
        expect([...unexpected]).toEqual([])
      } finally {
        await page.close()
        await pos.close()
      }
    } finally {
      await app.close()
    }
  },
})

test.use({ hasTouch: true, trace: 'off', screenshot: 'off' })

test('M5 I04 · temporary PINs stay matched to staff after length change', async ({
  page,
  identity,
}, info) => {
  await expect(page).toHaveURL(identity.url)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const fill = (name: string, value: string) => page.getByLabel(name, { exact: true }).fill(value)
  const setPin = async (value: string) => {
    await fill('新 PIN', value)
    await fill('确认新 PIN', value)
  }
  const pad = page.getByRole('group', { name: '请输入员工 PIN' })
  await fill('姓名', '松庭店主')
  await setPin('0358')
  await button('创建店主账号').click()
  await button('已安全保存').click()
  await expect(pad).toBeVisible()
  await page.keyboard.type('0358')
  for (const [role, value] of [
    ['server', '1568'],
    ['cashier', '2597'],
  ] as const) {
    await button('新增员工').click()
    await fill('姓名', '周小松')
    await page.getByLabel('岗位').selectOption(role)
    await setPin(value)
    await fill('原因', '入职')
    await fill('管理人员 PIN', '0358')
    await button('确认新增').click()
  }
  const staff = page.locator('article').filter({ hasText: '周小松' })
  await expect(staff).toHaveCount(2)
  const cashierId = await staff.filter({ hasText: '收银员' }).locator('small').first().innerText()
  await button('切换 PIN 长度').click()
  await setPin('048217')
  await fill('原因', '调整位数')
  await fill('管理人员 PIN', '0358')
  await button('切换 PIN 长度').click()
  const table = page.getByRole('table', { name: '员工临时 PIN' })
  await expect(table.getByText('周小松', { exact: true })).toHaveCount(2)
  await expect(table.getByText('服务员', { exact: true })).toBeVisible()
  await expect(table.getByRole('row')).toHaveCount(3)
  await expect(page.locator('code')).toHaveCount(0)
  const cashier = table.getByRole('row').filter({ hasText: '收银员' })
  await expect(cashier).toContainText(cashierId)
  const value = await cashier.getByRole('cell').last().innerText()
  expect(/^\d{6}$/.test(value)).toBe(true)
  await page.screenshot({
    path: info.outputPath('temporary-list.png'),
    mask: [table.locator('td:last-child')],
  })
  await page.getByLabel('语言 / Language').selectOption('en')
  await expect(page.getByRole('table', { name: 'Temporary PINs' }).getByText('Cashier')).toBeVisible()
  await page.getByLabel('语言 / Language').selectOption('zh')
  await button('已安全保存').click()
  await expect(pad).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  await page.keyboard.type(value)
  await expect(page.getByRole('heading', { name: '首次登录请修改 PIN' })).toBeVisible()
  await expect(page.locator('header').getByText(/收银员/)).toBeVisible()
})

test('M5 I04 · explain new PIN rules before submission and keep login failures generic', async ({
  page,
  identity,
}, info) => {
  await expect(page).toHaveURL(identity.url)
  const pin = page.locator('[name=newPin]')
  const confirm = page.locator('[name=confirm]')
  const alert = page.getByRole('alert')
  const submit = page.locator('button[type=submit]')
  let attempts = 0
  page.on('request', (req) => {
    if (req.url().endsWith('/api/identity') && req.postDataJSON().action === 'setup') attempts++
  })
  await expect(pin).toHaveAccessibleDescription(/4 位数字.*不能全部相同.*连续递增或递减/)
  await page.getByLabel('姓名').fill('松庭店主')
  for (const [value, expected] of [
    ['123', '请输入 4 位数字'],
    ['12345', '请输入 4 位数字'],
    ['12a4', '只能使用数字 0–9'],
    ['1111', '数字不能全部相同'],
    ['1234', '数字不能连续递增'],
    ['4321', '数字不能连续递减'],
  ] as const) {
    await pin.fill(value)
    await confirm.fill(value)
    await submit.click()
    await expect(alert).toContainText(expected)
    await expect(pin).toBeFocused()
    await expect(alert).not.toContainText(value)
  }
  await page.screenshot({ path: info.outputPath('pin-rules.png') })
  await pin.fill('0358')
  await expect(alert).toHaveCount(0)
  await submit.click()
  await expect(alert).toHaveText('两次输入的 PIN 不一致')
  await expect(confirm).toBeFocused()
  expect(attempts).toBe(0)
  await page.getByLabel('语言 / Language').selectOption('en')
  await expect(alert).toHaveText('PINs do not match')
  await confirm.fill('0358')
  await submit.click()
  await expect(page.getByRole('heading', { name: 'Owner recovery code' })).toBeVisible()
  expect(attempts).toBe(1)
})

test('M5 I01 I02 I04 · initialize, restart, create staff, change temporary PIN and lock', async ({
  page,
  identity,
}, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const fill = (name: string, value: string) => page.getByLabel(name, { exact: true }).fill(value)
  const setPin = async (value: string) => {
    await fill('新 PIN', value)
    await fill('确认新 PIN', value)
  }
  const login = async (value: string) => {
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type(value)
  }
  await expect(page).toHaveURL(identity.url)
  await expect(page.getByRole('heading', { name: '创建店主账号' })).toBeVisible()
  await fill('姓名', '松庭店主')
  await setPin('0358')
  await button('创建店主账号').click()
  await expect(page.getByRole('heading', { name: '店主恢复码' })).toBeVisible()
  await button('已安全保存').click()
  await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
  await identity.restart()
  await login('1628')
  await expect(page.getByRole('alert')).toHaveText('PIN 无效，请重新输入')
  await login('0358')
  await button('切换 PIN 长度').click()
  await expect(page.locator('[name=newPin]')).toHaveAccessibleDescription(/6 位数字/)
  await setPin('123456')
  await fill('原因', '检查位数')
  await fill('管理人员 PIN', '0358')
  await button('切换 PIN 长度').click()
  await expect(page.getByRole('alert')).toHaveText('数字不能连续递增')
  await button('取消').click()
  await button('新增员工').tap()
  await fill('姓名', '周小松')
  await setPin('0358')
  await fill('原因', '新员工入职')
  await fill('管理人员 PIN', '0358')
  await button('确认新增').click()
  await expect(page.getByRole('alert')).toHaveText('该 PIN 不可用，请换一个')
  await setPin('0469')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await fill('管理人员 PIN', '0358')
  await button('确认新增').click()
  await expect(page.getByText('周小松', { exact: true })).toBeVisible()
  await page.keyboard.press('F12')
  await login('0469')
  await expect(page.getByRole('heading', { name: '首次登录请修改 PIN' })).toBeVisible()
  await expect(button('新增员工')).toHaveCount(0)
  await fill('当前 PIN', '0469')
  await setPin('0000')
  await button('确认修改').click()
  await expect(page.getByRole('alert')).toContainText('数字不能全部相同')
  await setPin('2963')
  await button('确认修改').click()
  await login('2963')
  await expect(page.getByText('周小松', { exact: true })).toBeVisible()
  await expect(button('新增员工')).toHaveCount(0)
  await button('锁屏').tap()
  await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
  await expect(page.getByText('周小松', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '1', exact: true })).toHaveCSS('min-height', '58px')
  expect(
    (await page.getByRole('button', { name: '1', exact: true }).boundingBox())?.width,
  ).toBeGreaterThanOrEqual(58)
  await page.screenshot({ path: info.outputPath('locked.png') })
  await page.clock.install()
  await login('2963')
  await expect(button('锁屏')).toBeVisible()
  await page.clock.fastForward(291000)
  await expect(page.getByText(/即将锁屏/)).toBeVisible()
  await page.getByRole('heading', { name: '我的账号' }).tap()
  await expect(page.getByText(/即将锁屏/)).toHaveCount(0)
  await page.clock.fastForward(301000)
  await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
  await login('2963')
  await button('周小松 · 服务员').click()
  await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
})

test('M5 I03 I06 D02 · pairing, moving to another device and owner recovery', async ({
  page,
  identity,
  browser,
}) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const fill = (name: string, value: string) => page.getByLabel(name, { exact: true }).fill(value)
  const pad = page.getByRole('group', { name: '请输入员工 PIN' })
  await fill('姓名', '松庭店主')
  await fill('新 PIN', '0358')
  await fill('确认新 PIN', '0358')
  await button('创建店主账号').click()
  const recovery = await page.locator('code').innerText()
  await button('已安全保存').click()
  await expect(pad).toBeVisible()
  await page.keyboard.type('0358')
  await button('设备管理').click()
  await button('生成配对码').click()
  await fill('新设备名称', '大厅副机')
  await button('生成配对码').click()
  const code = await page.locator('code').innerText()
  await button('已安全保存').click()
  const secondary = await browser.newContext()
  try {
    const other = await secondary.newPage()
    await other.goto(identity.url)
    await expect(other.getByText(/员工与设备.*设备管理.*生成配对码/)).toBeVisible()
    await expect(other.getByText(/6 位配对码.*5 分钟.*一次/)).toBeVisible()
    await expect(other.getByText(/隐私窗口/)).toBeVisible()
    await other.getByLabel('配对码', { exact: true }).fill(code)
    await other.getByRole('button', { name: '配对本机' }).click()
    const otherPad = other.getByRole('group', { name: '请输入员工 PIN' })
    await expect(otherPad).toBeVisible()
    await other.keyboard.type('0358')
    await expect(other.getByRole('button', { name: '新增员工' })).toBeVisible()
    await expect(pad).toBeVisible({ timeout: 10000 })
    await button('恢复店主账号').click()
    await fill('离线恢复码', recovery)
    await fill('新 PIN', '0562')
    await fill('确认新 PIN', '0562')
    await button('恢复店主账号').click()
    await expect(page.getByRole('heading', { name: '店主恢复码' })).toBeVisible()
    expect((await page.locator('code').innerText()) !== recovery).toBe(true)
    await button('已安全保存').click()
    await expect(otherPad).toBeVisible({ timeout: 10000 })
    await expect(pad).toBeVisible()
    await page.keyboard.type('0562')
    await expect(button('新增员工')).toBeVisible()
    await page.reload()
    await expect(pad).toBeVisible()
    await expect(page.locator('code')).toHaveCount(0)
  } finally {
    await secondary.close()
  }
})
