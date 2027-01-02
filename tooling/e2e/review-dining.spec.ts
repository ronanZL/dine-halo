import { expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type * as Pricing from '../../packages/pricing/src/index.ts'
import { test, button, choose, openTable } from './service-fixture.ts'

test.use({ hasTouch: true })
async function menuForReview(page: Page, url: string, revision: number) {
  const pricing = '../../packages/pricing/dist/index.js'
  const { demoMenu }: typeof Pricing = await import(pricing)
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  for (const [code, price] of Object.entries({ D12: 5000, D18: 3000, T01: 1201 }))
    menu.products.find((p) => p.code === code)!.base = price
  const result = await page.request.post(url + '/api/commands', {
    data: {
      commandId: randomUUID(),
      terminal: 'POS-47',
      kind: 'activate',
      approvedBy: 'Demo Chen',
      reason: 'H04 B20',
      revision,
      menu,
    },
  })
  expect(await result.json()).toMatchObject({ ok: true })
  await page.reload()
}
test('M4.7 B10 · move identical fried rice by touch, drag, selection, seat and bill', async ({
  page,
  store,
}) => {
  const click = press(page)
  await openTable(page, /A03/)
  for (const seat of [1, 2, 3]) {
    await click(seat + ' 号座')
    await click(/C12/)
    await click(/蛋花汤/)
    await click(/炒饭/)
    await click(/加入订单.*14.45/)
  }
  await send(page)
  const initial = await store.read()
  await click('分账')
  await click('新增账单')
  const dialog = page.getByRole('dialog')
  const rows = dialog.getByRole('article')
  const portion = (n: number) =>
    dialog.getByRole('checkbox', { name: 'A03 第 ' + n + ' 份', exact: true })
  const move = rows.last().getByRole('button', { name: /移入账单/ })
  for (const mode of ['touch', 'drag', 'keyboard']) {
    if (mode === 'touch') {
      await portion(1).tap()
      await move.tap()
    }
    if (mode === 'drag')
      await dialog
        .locator('label[draggable=true]')
        .filter({ has: page.getByRole('checkbox', { name: 'A03 第 1 份', exact: true }) })
        .dragTo(rows.last())
    if (mode === 'keyboard') {
      await portion(1).press('Space')
      await move.press('Enter')
    }
    await expect(rows.last()).toContainText('应收 $14.45')
    await click('撤销')
  }
  await portion(1).check()
  await portion(3).check()
  await move.click()
  await expect(rows.last()).toContainText('应收 $28.90')
  await click('选择 A03 2 号座')
  await move.click()
  await expect(rows.last()).toContainText('应收 $43.35')
  await rows
    .last()
    .getByRole('button', { name: /选择账单/ })
    .click()
  await rows
    .first()
    .getByRole('button', { name: /移入账单/ })
    .click()
  await expect(rows.first()).toContainText('应收 $43.35')
  await rows
    .last()
    .getByRole('button', { name: /删除账单/ })
    .click()
  await click('确认分账')
  await expect(dialog).toHaveCount(0)
  const after = await store.read()
  expect(after.tasks).toEqual(initial.tasks)
  expect(after.splits![0]!.bills[0]!.portionIds.slice().sort()).toEqual(
    initial.orders[0]!.portions.map((p) => p.id).sort(),
  )
})

test('M4.7 T10 · enter A05 after independent collections and send tea to A03 seat 1', async ({
  page,
  store,
}) => {
  const click = press(page)
  const dialog = page.getByRole('dialog')
  for (const table of [/A03/, /A05/]) {
    await openTable(page, table)
    await click('1 号座')
    await click(/T01/)
    await click(/A01/)
    await send(page)
    await click('分账')
    await click('按份分账')
    await click('确认分账')
    await click('按账收款')
    await dialog
      .getByRole('checkbox', { name: /账单 \d+/ })
      .first()
      .check()
    await click('正好')
    await click('确认收款')
    await expect(dialog).toContainText('剩余未付 $4.95')
    await click('返回桌图')
  }
  const before = await store.read()
  for (const add of [false, true]) {
    await click('合桌')
    await choose(page, '主桌', 'A03')
    await choose(page, '关联桌', 'A05')
    await click('确认合桌')
    await click(/^A05/)
    if (add) {
      await click('进入 A03 原单')
      await click('1 号座')
      await click(/T01/)
      await send(page)
      await click('桌台')
      await click(/^A05/)
    }
    await click('解除合桌')
    await click('确认解除')
    await expect(dialog).toHaveCount(0)
  }
  const after = await store.read()
  expect(after.tasks).toHaveLength(5)
  expect(after.settlements).toEqual(before.settlements)
  expect(after.orders.find((o) => o.tableId === 'A03')!.portions[2]).toMatchObject({
    originTableId: 'A03',
    seatNo: 1,
    status: 'sent',
  })
  expect(after.groups).toHaveLength(0)
})

const press = (page: Page) => (name: string | RegExp) => button(page, name).click({ timeout: 5000 })
async function send(page: Page) {
  const click = press(page)
  await click('提交厨房')
  await click('确认提交')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('M4.7 H04 · original, last and item owners on the same $80 order', async ({ page, store }) => {
  const click = press(page)
  await menuForReview(page, store.url, (await store.read()).catalog.revision)
  await openTable(page, /A03/)
  await choose(page, '演示操作人', 'Demo Front')
  await click(/D12/)
  await click('桌台')
  await choose(page, '演示操作人', 'Demo Lin')
  await click('服务员交接')
  await page.getByRole('dialog').getByLabel('A03', { exact: true }).check()
  await choose(page, '接收服务员', 'Demo Chen')
  await click('确认交接')
  await choose(page, '演示操作人', 'Demo Front')
  await click(/A03/)
  await click(/D18/)
  await send(page)
  await click('现金结账')
  await click('正好')
  await click('确认收款')
  await expect(button(page, /A03/)).toContainText('待清台')
  const paid = (await store.read()).orders[0]!
  expect(paid.payment).toMatchObject({ paid: 8000, collectedBy: 'Demo Front' })
  await click('订单')
  await page.getByLabel('订单范围').selectOption('all')
  await page.locator('summary').click()
  const credit = page.getByRole('region', { name: '业绩归属', exact: true })
  await expect(credit.locator('span')).toHaveText(['Demo Lin $50.00', 'Demo Chen $30.00'])
  for (const [rule, name] of [
    ['原服务员', 'Demo Lin'],
    ['最后负责人', 'Demo Chen'],
  ] as const) {
    await click('设置')
    await click('营业设置')
    await choose(page, '业绩归属', rule)
    await click('保存服务规则')
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
    await expect(credit.locator('span')).toHaveText([name + ' $80.00'])
  }
  expect((await store.read()).orders[0]).toEqual(paid)
})

test('M4.7 B20 · paid extra cent is absent from the new allocation after restart', async ({
  page,
  store,
}) => {
  const click = press(page)
  await menuForReview(page, store.url, (await store.read()).catalog.revision)
  await openTable(page, /A03/)
  await click(/T01/)
  await send(page)
  await click('分账')
  await click('均分与分摊')
  await page.getByLabel('付款人数', { exact: true }).fill('2')
  await choose(page, '尾差归属', '第 2 账')
  await click('应用分摊')
  await click('反向排序')
  await click('确认分账')
  await click('按账收款')
  await page.getByRole('checkbox', { name: '账单 2', exact: true }).check()
  await click('正好')
  await click('确认收款')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('剩余未付 $6.00')
  await store.restart()
  await click(/A03/)
  await click('分账')
  await dialog.getByText('已付锁定', { exact: true }).click()
  await expect(dialog.locator('details[open]')).toContainText('$6.01')
  await expect(dialog.getByRole('article')).toHaveCount(1)
  await click('均分与分摊')
  await page.getByLabel('付款人数', { exact: true }).fill('2')
  await click('应用分摊')
  await click('确认分账')
  await expect(dialog).toHaveCount(0)
  const after = await store.read()
  expect(after.settlements).toMatchObject([{ paid: 601 }])
  expect(after.splits![0]!.bills.map((b) => b.total)).toEqual([300, 300])
})

test('M4.7 T06 T07 · transfer, merge and hand off two shared dishes, skip a hold, then fire it', async ({
  page,
  store,
}) => {
  const click = press(page)
  for (const table of [/A03/, /A05/]) {
    await openTable(page, table)
    await click(/T01/)
    await click('1 号座')
    await click(/A01/)
    await send(page)
    if (table.source === 'A03') {
      await click(/T01/)
      await click('编辑第 3 份')
      await click('暂缓送厨')
      await click(/A01/)
    }
    await click('桌台')
  }
  const before = await store.read()
  await click('转桌')
  await choose(page, '原桌台', 'A03')
  await choose(page, '目标桌台', 'A06')
  await click('确认转桌')
  await click('合桌')
  await choose(page, '主桌', 'A06')
  await choose(page, '关联桌', 'A05')
  await click('确认合桌')
  await click('服务员交接')
  await page.getByRole('dialog').getByLabel('A06', { exact: true }).check()
  await choose(page, '接收服务员', 'Demo Wu')
  await click('确认交接')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const after = await store.read()
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  for (const order of after.orders)
    expect(order.portions.slice(0, 2).map((p) => p.seatNo)).toEqual([null, 1])
  await choose(page, '演示操作人', 'Demo Wu')
  await click(/^A05/)
  await click('进入 A06 原单')
  await send(page)
  const sent = await store.read()
  expect(sent.tasks).toHaveLength(5)
  const held = before.orders.flatMap((o) => o.portions).find((p) => p.heldAt)!
  expect(sent.orders.flatMap((o) => o.portions).find((p) => p.id === held.id)?.heldAt).toBe(held.heldAt)
  await click('立即叫起第 3 份')
  await click('确认叫起')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const latest = await store.read()
  expect(latest.tasks).toHaveLength(6)
  expect(latest.tasks.find((t) => t.portionId === held.id)).toMatchObject({ tableId: 'A06' })
})
