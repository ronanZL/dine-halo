import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import { test, button, choose, openTable, shoot } from './service-fixture.ts'

test.use({ hasTouch: true })

const dialog = (page: Page) => page.getByRole('dialog')
const bills = (page: Page) => dialog(page).getByRole('article')
const portion = (page: Page, n: number) =>
  dialog(page).getByRole('checkbox', { name: 'A03 第 ' + n + ' 份', exact: true })

async function send(page: Page) {
  await button(page, '提交厨房').click()
  await button(page, '确认提交').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, '分账')).toBeEnabled()
}

async function comboBatch(page: Page, seat: number, fried: boolean) {
  const click = (name: string | RegExp) => button(page, name).click()
  await click(seat + ' 号座')
  await click(/C12/)
  await click(/蛋花汤/)
  if (fried) await click(/炒饭/)
  await click(fried ? /加入订单.*14.45/ : /加入订单.*12.95/)
  await send(page)
}

test('M4.4 B01 B09 B10 B15 · move a complete combo by touch, drag and keyboard', async ({
  page,
  store,
}, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  await openTable(page, /A03/)
  await comboBatch(page, 1, false)
  await comboBatch(page, 2, true)
  const before = await store.read()
  await click('分账')
  const rows = bills(page)
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('应收 $27.40')
  await click('按座分账')
  const split = async () => {
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText('应收 $12.95')
    await expect(rows.last()).toContainText('应收 $14.45')
  }
  const together = async () => {
    await expect(rows.first()).toContainText('应收 $27.40')
    await expect(rows.last()).toContainText('应收 $0.00')
  }
  await split()
  await shoot(page, info, 'split-seats')
  const move = rows.first().getByRole('button', { name: /移入账单/ })
  await portion(page, 2).tap()
  await move.tap()
  await together()
  await click('撤销')
  await split()
  await dialog(page)
    .locator('label[draggable=true]')
    .filter({ has: page.getByRole('checkbox', { name: 'A03 第 2 份' }) })
    .dragTo(rows.first())
  await together()
  await click('撤销')
  await split()
  await portion(page, 2).press('Space')
  await move.press('Enter')
  await together()
  await click('撤销')
  await split()
  await click('重做')
  await together()
  await expect(rows.first().getByRole('button', { name: /删除账单/ })).toBeDisabled()
  await rows
    .last()
    .getByRole('button', { name: /删除账单/ })
    .click()
  await expect(rows).toHaveCount(1)
  await click('新增账单')
  await click('选择 A03 2 号座')
  await rows
    .last()
    .getByRole('button', { name: /移入账单/ })
    .click()
  await split()
  await rows
    .last()
    .getByRole('button', { name: /选择账单/ })
    .click()
  await move.click()
  await together()
  await click('撤销')
  await split()
  await click('按菜分账')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('应收 $27.40')
  await click('撤销')
  await split()
  await portion(page, 1).check()
  await portion(page, 2).check()
  await click('移至待分配')
  await expect(dialog(page)).toContainText('待分配 $27.40')
  await click('撤销')
  await split()
  await shoot(page, info, 'split-moved')
  await click('取消')
  await click('分账')
  await expect(rows).toHaveCount(1)
  await click('取消')
  const final = await store.read()
  expect(final.orders).toEqual(before.orders)
  expect(final.tasks).toEqual(before.tasks)
  expect(final.tickets).toEqual(before.tickets)
  expect(final.stock).toEqual(before.stock)
  expect(final.dining).toEqual(before.dining)
})

test('M4.4 B02 B13 B14 · unfinished allocation survives handoff, transfer and Store Core restart', async ({
  page,
  store,
}, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  await openTable(page, /A03/)
  await click(/T01/)
  await click('1 号座')
  await click(/A01/)
  await send(page)
  const before = await store.read()
  const [tea, roll] = before.orders[0]!.portions
  await click('分账')
  await bills(page).first().getByRole('textbox').fill('主客')
  await portion(page, 1).check()
  await click('移至待分配')
  await expect(dialog(page)).toContainText('待分配 $2.50')
  await expect(button(page, '确认分账')).toBeDisabled()
  await shoot(page, info, 'split-unassigned')
  await click('保存进度')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, '现金结账')).toBeDisabled()
  const saved = await store.read()
  expect(saved.splits).toMatchObject([
    {
      confirmed: false,
      unassigned: [tea!.id],
      bills: [{ name: '主客', portionIds: [roll!.id], total: 495 }],
    },
  ])
  const bill = saved.splits![0]!.bills[0]!
  await click('桌台')
  await expect(button(page, /A03/)).toContainText('分账未完成')
  await shoot(page, info, 'split-floor')
  await click('服务员交接')
  await dialog(page).getByLabel('A03', { exact: true }).check()
  await choose(page, '接收服务员', 'Demo Chen')
  await click('确认交接')
  await expect(dialog(page)).toHaveCount(0)
  await click('转桌')
  await choose(page, '原桌台', 'A03')
  await choose(page, '目标桌台', 'A06')
  await click('确认转桌')
  await expect(button(page, /A06/)).toContainText('分账未完成')
  await store.restart()
  await expect(button(page, /A06/)).toContainText('分账未完成')
  await choose(page, '演示操作人', 'Demo Chen')
  await click(/A06/)
  await expect(button(page, '现金结账')).toBeDisabled()
  const restored = await store.read()
  expect(restored.splits![0]!.bills).toEqual([bill])
  const order = restored.orders[0]!
  const check = order.check!
  const response = await page.request.post(store.url + '/api/commands', {
    data: {
      kind: 'cash',
      commandId: randomUUID(),
      terminal: 'POS-01',
      actor: 'Demo Chen',
      orderId: order.id,
      version: order.version,
      dayId: order.dayId,
      checkId: check.id,
      expectedCheck: { version: check.version, due: check.due },
      tendered: check.due,
    },
  })
  expect(await response.json()).toMatchObject({ ok: false, error: { code: 'SPLIT_INCOMPLETE' } })
  await click('分账')
  await expect(bills(page).first().getByRole('textbox')).toHaveValue('主客')
  await expect(dialog(page)).toContainText('待分配 $2.50')
  await expect(button(page, '确认分账')).toBeDisabled()
  await shoot(page, info, 'split-restored')
  await click('新增账单')
  await dialog(page)
    .getByRole('checkbox', { name: /第 1 份/ })
    .check()
  await bills(page)
    .last()
    .getByRole('button', { name: /移入账单/ })
    .click()
  await click('确认分账')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, '现金结账')).toBeEnabled()
  const ready = await store.read()
  expect(ready.splits).toMatchObject([
    {
      confirmed: true,
      unassigned: [],
      bills: [bill, { portionIds: [tea!.id], total: 250 }],
    },
  ])
  expect(ready.tasks).toEqual(before.tasks)
  expect(ready.stock).toEqual(before.stock)
  await click('现金结账')
  await click('正好')
  await click('确认收款')
  await expect(button(page, /A06/)).toContainText('待清台')
  expect((await store.read()).orders[0]?.payment).toMatchObject({
    paid: 745,
    tableId: 'A06',
    collectedBy: 'Demo Chen',
  })
})

test('M4.4 B09 B10 B15 · per-seat default follows seats across batches and reset', async ({
  page,
  store,
}, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  await click('设置')
  await click('营业设置')
  await choose(page, '默认账单', '按座生成')
  const result = page.waitForResponse('**/api/commands')
  await click('保存默认账单')
  expect((await result).ok()).toBe(true)
  await dialog(page).getByRole('button', { name: '关闭', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await store.read()).splitMode).toBe('seat')
  await openTable(page, /A03/)
  for (const seat of [1, 2, 2]) await comboBatch(page, seat, true)
  const before = await store.read()
  const auto = before.splits![0]!
  expect(auto.confirmed).toBe(true)
  expect(auto.bills.map((b) => b.total)).toEqual([1445, 2890])
  await click('分账')
  await expect(bills(page)).toHaveCount(2)
  await shoot(page, info, 'split-default')
  await portion(page, 2).check()
  await bills(page)
    .first()
    .getByRole('button', { name: /移入账单/ })
    .click()
  await click('确认分账')
  await expect(dialog(page)).toHaveCount(0)
  const moved = (await store.read()).splits![0]!
  const ids = before.orders[0]!.portions.map((p) => p.id)
  expect(moved.bills.map((b) => b.portionIds)).toEqual([[ids[0], ids[1]], [ids[2]]])
  await click('分账')
  await click('按份分账')
  await expect(bills(page)).toHaveCount(3)
  await click('确认分账')
  await expect(dialog(page)).toHaveCount(0)
  const saved = await store.read()
  expect(saved.splits![0]!.bills).toHaveLength(3)
  await click('分账')
  await click('按座分账')
  await expect(bills(page)).toHaveCount(2)
  await click('取消')
  await click('分账')
  await expect(bills(page)).toHaveCount(3)
  await click('重置')
  await expect(dialog(page)).toHaveCount(0)
  await click('分账')
  await expect(bills(page)).toHaveCount(2)
  expect((await store.read()).tasks).toEqual(before.tasks)
})

test('M4.4 B11 B12 · independent tables join bills, order more, then restore balances', async ({
  page,
  store,
  context,
}, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  await openTable(page, /A05/)
  await click(/T01/)
  await send(page)
  await click('桌台')
  await openTable(page, /A03/)
  await click(/A01/)
  await send(page)
  const before = await store.read()
  await click('分账')
  await click('跨桌合账')
  await dialog(page).getByLabel('A05', { exact: true }).check()
  await click('加入合账')
  await click('合为一账')
  await expect(bills(page)).toHaveCount(1)
  await expect(bills(page).first()).toContainText('应收 $7.45')
  await shoot(page, info, 'split-cross-table')
  await click('确认分账')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, '现金结账')).toBeDisabled()
  const joined = await store.read()
  expect(joined.groups).toEqual([])
  expect(joined.splits).toMatchObject([{ confirmed: true, bills: [{ total: 745 }] }])
  expect(joined.splits![0]!.orderIds.slice().sort()).toEqual(before.orders.map((o) => o.id).sort())
  expect(joined.tasks).toEqual(before.tasks)
  expect(joined.stock).toEqual(before.stock)
  await click('桌台')
  await click(/A05/)
  await expect(button(page, '现金结账')).toBeDisabled()
  const peer = await context.newPage()
  try {
    await peer.goto(store.url)
    await button(peer, /A03/).click()
    await button(peer, '分账').click()
    await expect(button(peer, '确认分账')).toBeEnabled()
    await click(/T01/)
    await send(page)
    await expect(button(peer, '确认分账')).toBeDisabled()
    await expect(button(peer, '保存进度')).toBeDisabled()
    await expect(dialog(peer)).toContainText('订单已更新')
    await shoot(peer, info, 'split-stale')
  } finally {
    await peer.close()
  }
  await expect(button(page, '现金结账')).toBeDisabled()
  await click('分账')
  await expect(dialog(page)).toContainText('待分配 $2.50')
  await expect(button(page, '确认分账')).toBeDisabled()
  await shoot(page, info, 'split-cross-table-add')
  await click('新增账单')
  await dialog(page).getByRole('checkbox', { name: 'A05 第 2 份', exact: true }).check()
  await bills(page)
    .last()
    .getByRole('button', { name: /移入账单/ })
    .click()
  await click('确认分账')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, '现金结账')).toBeDisabled()
  expect((await store.read()).splits).toMatchObject([
    { confirmed: true, bills: [{ total: 745 }, { total: 250 }] },
  ])
  await click('分账')
  await click('解除合账')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, '现金结账')).toBeEnabled()
  const separate = await store.read()
  expect(separate.orders.find((o) => o.tableId === 'A03')?.check?.due).toBe(495)
  expect(separate.orders.find((o) => o.tableId === 'A05')?.check?.due).toBe(500)
  expect(separate.tasks).toHaveLength(3)
  expect(separate.dining?.sessions).toHaveLength(2)
  for (const session of separate.dining!.sessions)
    expect(session).toMatchObject({ guests: 3, server: 'Demo Lin', groupId: null })
  await click('桌台')
  await click(/A03/)
  await expect(button(page, '现金结账')).toBeEnabled()
})

test('M4.4 F02 · double click, lose the save receipt and recover once after restart', async ({
  page,
  store,
}) => {
  await openTable(page, /A03/)
  await comboBatch(page, 1, false)
  await button(page, '分账').click()
  await portion(page, 1).check()
  await button(page, '移至待分配').click()
  const requests: string[] = []
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/api/commands')) requests.push(req.postData()!)
  })
  await page.route(
    '**/api/commands',
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await button(page, '保存进度').dblclick()
  const retry = button(page, '用原命令重试')
  await expect(retry.first()).toBeVisible()
  expect(requests).toHaveLength(1)
  const saved = await store.read()
  expect(saved.splits).toMatchObject([
    { confirmed: false, version: 1, unassigned: [saved.orders[0]!.portions[0]!.id] },
  ])
  await store.restart()
  await retry.click()
  await expect(retry).toHaveCount(0)
  expect(requests).toEqual([requests[0], requests[0]])
  const after = await store.read()
  expect(after.splits).toEqual(saved.splits)
  expect(after.orders).toEqual(saved.orders)
  expect(after.audit.filter((a) => a.kind === 'saveSplit' && a.outcome === 'success')).toHaveLength(1)
})
