import { expect, type Page } from '@playwright/test'
import { test, button, openTable, shoot, choose } from './service-fixture.ts'

test.use({ hasTouch: true })
const clicker = (p: Page) => (label: string | RegExp) => button(p, label).click()
const box = (p: Page, n: number) => p.getByRole('checkbox', { name: '账单 ' + n, exact: true })
const modal = (p: Page) => p.getByRole('dialog')
async function setup(page: Page) {
  const click = clicker(page)
  await openTable(page, /A03/)
  await click(/T01/)
  await click(/A01/)
  await click(/T01/)
  await click('提交厨房')
  await click('确认提交')
  await click('分账')
  await click('按份分账')
  await click('确认分账')
  await button(page, '按账收款').tap()
}
test('M4.6 C01 C16 C18 C19 · select two checks, review large change and find one cash receipt', async ({
  page,
  store,
}, info) => {
  await setup(page)
  const click = clicker(page)
  await box(page, 1).press('Space')
  await box(page, 2).tap()
  const cash = page.getByLabel('交入现金', { exact: true })
  await cash.fill('7')
  await expect(button(page, '确认收款')).toBeDisabled()
  await cash.fill('100')
  await expect(button(page, '确认收款')).toBeDisabled()
  await page.getByLabel('已核对大额找零').check()
  await expect(modal(page)).toContainText('$92.55')
  await shoot(page, info, 'multi-review')
  await button(page, '确认收款').dblclick()
  await expect(modal(page)).toContainText('本次净收 $7.45')
  await expect(modal(page)).toContainText('剩余未付 $2.50')
  await shoot(page, info, 'multi-partial')
  const state = await store.read()
  expect(state.settlements).toMatchObject([{ paid: 745, tendered: 10000, change: 9255 }])
  const serial = state.settlements![0]!.id
  await box(page, 3).check()
  await click('正好')
  expect((await store.read()).settlements).toHaveLength(1)
  await click('确认收款')
  await expect(modal(page)).toHaveCount(0)
  await expect(button(page, /A03/)).toContainText('待清台')
  await click('订单')
  await page.getByLabel('查找订单').fill(serial)
  await expect(page.getByText(serial, { exact: false }).first()).toBeVisible()
  await expect(page.getByText(/92\.55/).first()).toBeVisible()
  for (const name of ['账单历史', '收款记录']) {
    await click(name)
    await page.getByLabel('按流水查找').fill(serial)
    await expect(page.getByText(serial, { exact: false }).first()).toBeVisible()
    await expect(page.getByText(/92\.55/).first()).toBeVisible()
  }
  await shoot(page, info, 'cash-history')
})

test('M4.6 C14 C21 · leave unsent tea on another bill before taking cash', async ({
  page,
  store,
}, info) => {
  const click = clicker(page)
  await setup(page)
  await click('返回点餐')
  await click(/T01/)
  await click('按账收款')
  await box(page, 1).check()
  await click('正好')
  await expect(button(page, '确认收款')).toBeDisabled()
  await choose(page, '第 4 份付款归属', '账单 3')
  await expect(box(page, 1)).not.toBeChecked()
  await box(page, 1).check()
  await click('正好')
  await page.getByLabel('第 4 份付款归属').scrollIntoViewIfNeeded()
  await shoot(page, info, 'unsent-owner')
  await click('确认收款')
  await expect(modal(page)).toContainText('本次净收 $2.50')
  expect((await store.read()).orders[0]).toMatchObject({ splitPaid: 250, unsentCount: 1 })
})

test('M4.6 E03 · settle two independent tables with one receipt', async ({ page, store }) => {
  const click = clicker(page)
  for (const [table, item] of [
    [/A05/, /T01/],
    [/A03/, /A01/],
  ] as const) {
    await openTable(page, table)
    await click(item)
    await click('提交厨房')
    await click('确认提交')
    if (table.source === 'A05') await click('桌台')
  }
  await click('分账')
  await click('跨桌合账')
  await modal(page).getByLabel('A05', { exact: true }).check()
  await click('加入合账')
  await click('合为一账')
  await click('确认分账')
  await click('按账收款')
  await box(page, 1).check()
  await click('正好')
  await click('确认收款')
  for (const table of [/A03/, /A05/]) await expect(button(page, table)).toContainText('待清台')
  const state = await store.read()
  expect(state.settlements).toMatchObject([{ paid: 745, change: 0 }])
  expect(new Set(state.settlements![0]!.bills[0]!.lines.map((l) => l.orderId)).size).toBe(2)
})

test('M4.6 C13 F02 · recover one split receipt after loss and restart', async ({ page, store }) => {
  const click = clicker(page)
  await setup(page)
  await box(page, 1).check()
  await click('正好')
  await page.route(
    '**/api/commands',
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await click('确认收款')
  await expect(button(page, '用原命令重试').first()).toBeVisible()
  const saved = await store.read()
  expect(saved.settlements).toHaveLength(1)
  await store.restart()
  await button(page, '用原命令重试').first().click()
  await expect(button(page, '用原命令重试')).toHaveCount(0)
  expect((await store.read()).settlements).toEqual(saved.settlements)
})
