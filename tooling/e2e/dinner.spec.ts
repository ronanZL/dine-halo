import type * as Pricing from '../../packages/pricing/src/index.ts'
import { randomUUID } from 'node:crypto'
import type { State } from '../../packages/contracts/src/index.ts'
import { expect, type Page } from '@playwright/test'
import { test, button, choose, shoot } from './service-fixture.ts'
import { confirmTable } from './dining.ts'

test.use({ hasTouch: true })
async function setupMenu(
  page: Page,
  store: { url: string; read: () => Promise<State> },
  prices: Record<string, number>,
) {
  const pricing = '../../packages/pricing/dist/index.js'
  const { demoMenu }: typeof Pricing = await import(pricing)
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  for (const [code, price] of Object.entries(prices))
    menu.products.find((p) => p.code === code)!.base = price
  const res = await page.request.post(store.url + '/api/commands', {
    data: {
      commandId: randomUUID(),
      terminal: 'POS-47',
      kind: 'activate',
      approvedBy: 'Demo Chen',
      reason: 'E01',
      revision: (await store.read()).catalog.revision,
      menu,
    },
  })
  expect(await res.json()).toMatchObject({ ok: true })
  await page.reload()
}

test('M4.7 B15 C18 C19 · cash controls and editing the remaining checks', async ({ page, store }) => {
  await setupMenu(page, store, { D12: 3300, D18: 3100, T01: 2900, A01: 3200 })
  const click = (name: string | RegExp) => button(page, name).click({ timeout: 5000 })
  const dialog = page.getByRole('dialog')
  await click('设置')
  await click('营业设置')
  await page.getByLabel('大额找零阈值', { exact: true }).fill('50')
  await click('保存阈值')
  await expect.poll(async () => (await store.read()).changeConfigured).toBe(true)
  await page.reload()
  await click(/A03/)
  await confirmTable(page, 4)
  for (const code of [/D12/, /D18/, /T01/, /A01/]) await click(code)
  await click('提交厨房')
  await click('确认提交')
  await click('分账')
  await click('按份分账')
  await click('确认分账')
  await click('按账收款')
  const box = (i: number) => dialog.getByRole('checkbox', { name: '账单 ' + i, exact: true })
  await box(1).tap()
  await button(page, '正好').tap()
  await click('确认收款')
  await expect(dialog).toContainText('剩余未付 $92.00')
  const first = (await store.read()).settlements!
  await click('返回点餐')
  await click('分账')
  const rows = dialog.getByRole('article')
  await expect(rows).toHaveCount(3)
  await expect(rows.first().getByRole('button', { name: /删除账单/ })).toBeDisabled()
  await click('合为一账')
  await click('撤销')
  await expect(rows).toHaveCount(3)
  await click('重做')
  await expect(rows).toHaveCount(1)
  await click('取消')
  expect((await store.read()).settlements).toEqual(first)
  await click('按账收款')
  await box(2).press('Space')
  const cash = page.getByLabel('交入现金', { exact: true })
  await button(page, '正好').press('Enter')
  await expect(cash).toHaveValue('31.00')
  const keys = (await dialog.getByRole('button', { name: /^\$/ }).allTextContents()).map((k) =>
    Number(k.slice(1)),
  )
  expect(keys.length).toBeGreaterThan(0)
  expect(new Set(keys).size).toBe(keys.length)
  expect(keys.every((k) => k >= 31)).toBe(true)
  await button(page, '$100.00').tap()
  await expect(dialog).toContainText('$69.00')
  await expect(button(page, '确认收款')).toBeDisabled()
  expect((await store.read()).settlements).toEqual(first)
  await cash.fill('40')
  await button(page, '确认收款').press('Enter')
  await expect(dialog).toContainText('累计实收 $64.00')
  await expect(dialog).toContainText('剩余未付 $61.00')
  await expect(dialog).toContainText('找零 $9.00')
  const second = (await store.read()).settlements!.find((r) => r.paid === 3100)!
  await click('返回桌图')
  await click('订单')
  await page.getByLabel('查找订单').fill(second.id)
  await expect(page.getByText(second.id, { exact: false }).first()).toBeVisible()
  for (const tab of ['账单历史', '收款记录']) {
    await click(tab)
    await page.getByLabel('按流水查找').fill(second.id)
    await expect(page.getByText(second.id, { exact: false }).first()).toBeVisible()
  }
  await click('堂食')
  await click(/A03/)
  await click('按账收款')
  await box(3).check()
  await box(4).check()
  await click('正好')
  await click('确认收款')
  await expect(button(page, /A03/)).toContainText('待清台')
})

test('M4.7 E01–E04 F06 · dinner for four from seats to a sealed report', async ({
  page,
  store,
}, info) => {
  await setupMenu(page, store, { D12: 1000, D18: 1100, T01: 1200, A01: 1300, C12: 1201 })
  const click = (name: string | RegExp) => button(page, name).click({ timeout: 5000 })
  const dialog = page.getByRole('dialog')
  const send = async () => {
    await click('提交厨房')
    await click('确认提交')
    await expect(dialog).toHaveCount(0)
  }
  for (const [table, staff, dish, second] of [
    [/^A03/, 'Demo Lin', /D12/, /D18/],
    [/^A05/, 'Demo Chen', /T01/, /A01/],
  ] as const) {
    await choose(page, '演示操作人', staff)
    await button(page, table).tap()
    await confirmTable(page, 2)
    await click('1 号座')
    await click(dish)
    await click('2 号座')
    await click(second)
    await send()
    await click('桌台')
  }
  await choose(page, '演示操作人', 'Demo Lin')
  await button(page, '合桌').press('Enter')
  await choose(page, '主桌', 'A03')
  await choose(page, '关联桌', 'A05')
  await choose(page, '统一负责人', 'Demo Lin')
  await click('确认合桌')
  const merged = await store.read()
  expect(merged.tasks).toHaveLength(4)
  expect(merged.groups).toMatchObject([{ guests: 4, due: 4600 }])
  await click(/^A03/)
  await click('进入 A03 原单')
  await page.getByLabel('跨桌共享', { exact: true }).check()
  await click(/C12/)
  await click(/蛋花汤/)
  await click(/加入订单.*12.01/)
  await send()
  await click('确认归属')
  await click('分账')
  await click('跨桌合账')
  await dialog.getByLabel('A05', { exact: true }).check()
  await click('加入合账')
  await click('合为一账')
  await click('新增账单')
  await click('新增账单')
  const rows = dialog.getByRole('article')
  const portion = (name: string) => dialog.getByRole('checkbox', { name, exact: true })
  for (const [i, table] of ['A03', 'A05'].entries()) {
    await portion(table + ' 第 2 份').press('Space')
    await rows
      .nth(i + 1)
      .getByRole('button', { name: /移入账单/ })
      .tap()
  }
  await portion('A03 第 3 份').check()
  await click('均分与分摊')
  await page.getByLabel('第 1 账参与', { exact: true }).uncheck()
  await click('应用分摊')
  for (const [i, amount] of ['$22.00', '$17.01', '$19.00'].entries())
    await expect(rows.nth(i)).toContainText(amount)
  await shoot(page, info, 'dinner-share')
  await click('确认分账')
  await expect(dialog).toHaveCount(0)
  const grouped = await store.read()
  expect(grouped.tasks).toHaveLength(5)
  expect(grouped.splits![0]!.bills.flatMap((b) => b.pieces?.map((p) => p.total) ?? [])).toEqual([
    601, 600,
  ])
  const pay = async (number: number, cash: string, change: string) => {
    const check = dialog.getByRole('checkbox', { name: '账单 ' + number, exact: true })
    await expect(check).toBeEnabled()
    await check.press('Space')
    await expect(check).toBeChecked()
    await page.getByLabel('交入现金', { exact: true }).fill(cash)
    await expect(dialog.getByRole('heading', { level: 2, name: change, exact: true })).toBeVisible()
    await button(page, '确认收款').dblclick()
  }
  await click('按账收款')
  await pay(1, '25', '$3.00')
  await expect(dialog).toContainText('剩余未付 $36.01')
  await store.restart()
  await click(/^A05/)
  await click('进入 A05 原单')
  await click('分账')
  await expect(dialog).toContainText('已付锁定')
  await click('取消')
  await click('桌台')
  await click('营业')
  await click('日结')
  await expect(button(page, '确认日结')).toBeDisabled()
  await shoot(page, info, 'dinner-open')
  await click('关闭')
  await click('堂食')
  await click(/^A05/)
  await click('进入 A05 原单')
  await click('按账收款')
  await pay(2, '20', '$2.99')
  await expect(dialog).toContainText('剩余未付 $19.00')
  await pay(3, '19', '$0.00')
  await expect(dialog).toHaveCount(0)
  for (const t of [/^A03/, /^A05/]) await expect(button(page, t)).toContainText('待清台')
  await click('营业')
  await click('日结')
  await page.getByRole('checkbox', { name: /已核对全部待清台桌/ }).check()
  await button(page, '确认日结').press('Enter')
  await expect(page.getByText(/已日结/)).toBeVisible()
  await shoot(page, info, 'dinner-sealed')
  await store.restart()
  const final = await store.read()
  expect(final.dining!.sessions).toHaveLength(0)
  expect(final.settlements).toHaveLength(3)
  expect(final.days[0]!.report).toMatchObject({
    orders: 2,
    due: 5801,
    tendered: 6400,
    change: 599,
    net: 5801,
    metrics: { guests: 4, sessions: 1, opens: 2, merges: 1, payments: 3, checks: 3, perGuest: 1450 },
  })
  await click('营业')
  await page.getByText('批次明细', { exact: true }).click()
  const report = page.locator('article')
  for (const payment of final.settlements!) await expect(report).toContainText(payment.id)
  for (const order of final.orders) {
    for (const portion of order.portions) {
      if (portion.seatNo) await expect(report).toContainText(order.tableId + ' #' + portion.seatNo)
      // Once in the original order, then once per check that paid for this portion.
      const uses = portion.seatNo ? 2 : 3
      await expect(report.getByText(portion.id, { exact: false })).toHaveCount(uses)
    }
  }
})
