import { expect, type Page } from '@playwright/test'
import { test, button, choose, openTable, shoot } from './service-fixture.ts'

test.use({ hasTouch: true })

async function previewMove(page: Page) {
  await button(page, '转桌').press('Enter')
  await choose(page, '原桌台', 'A03')
  await choose(page, '目标桌台', 'A06')
  await expect(button(page, '确认转桌')).toBeEnabled()
}

test('M4.2 T04 H01 H05 F02 · preserve dishes, transfer two tables and verify kitchen routing', async ({
  page,
  store,
}, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  const dialog = page.getByRole('dialog')
  await openTable(page, /A03/)
  await click(/T01/)
  await click('提交厨房')
  await click('确认提交')
  await expect(button(page, '现金结账')).toBeEnabled()
  await click('2 号座')
  await click(/C12/)
  await click(/蛋花汤/)
  await click(/加入订单.*12.95/)
  await click('编辑第 2 份')
  await click('暂缓送厨')
  await expect(button(page, '恢复第 2 份')).toBeVisible()
  await click(/A01/)
  await expect(button(page, '编辑第 3 份')).toBeVisible()
  await click('桌台')
  const before = await store.read()
  const order = before.orders[0]!
  const source = before.dining!.sessions[0]!
  expect(order.check?.due).toBe(250)
  expect(order.portions[1]?.heldAt).toBeTruthy()
  expect(before.tasks).toMatchObject([{ tableId: 'A03', batchNo: 1 }])
  await previewMove(page)
  await click('取消')
  await expect(dialog).toHaveCount(0)
  expect((await store.read()).dining).toEqual(before.dining)
  await previewMove(page)
  await shoot(page, info, 'move-preview')
  if (info.project.name === '1280') {
    await page.route(
      '**/api/commands',
      async (route) => {
        expect((await route.fetch()).ok()).toBe(true)
        await route.abort('failed')
      },
      { times: 1 },
    )
  }
  await button(page, '确认转桌').tap()
  if (info.project.name === '1280') {
    await expect(page.getByText(/转桌结果待查/).first()).toBeVisible()
    await page.reload()
    await click('用原命令重试')
    await expect(page.getByRole('status')).toContainText('转桌已确认')
  }
  await expect(button(page, /A03/)).toContainText('空闲')
  await expect(button(page, /A06/)).toContainText('暂缓 1 份')
  const moved = await store.read()
  expect(moved.audit.filter((a) => a.kind === 'moveTable')).toMatchObject([{ outcome: 'success' }])
  expect(moved.dining?.sessions).toMatchObject([
    {
      sessionId: source.sessionId,
      tableId: 'A06',
      started: source.started,
      guests: 3,
      server: 'Demo Lin',
    },
  ])
  expect(moved.orders[0]?.portions).toEqual(order.portions)
  expect(moved.orders[0]?.check).toEqual(order.check)
  await openTable(page, /A03/)
  await click('桌台')
  await click('服务员交接')
  for (const table of ['A03', 'A06']) await dialog.getByLabel(table, { exact: true }).check()
  await choose(page, '接收服务员', 'Demo Chen')
  await expect(dialog).toContainText('暂缓 1 份')
  await expect(dialog).toContainText('待送 1 份')
  await expect(dialog).toContainText('未收 $2.50')
  await shoot(page, info, 'batch-handoff')
  await click('确认交接')
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await choose(page, '桌图视图', '服务员')
  for (const table of [/A03/, /A06/]) await expect(button(page, table)).toContainText('Demo Chen')
  const handed = await store.read()
  expect(handed.tasks).toEqual(before.tasks)
  expect(handed.tickets).toEqual(before.tickets)
  expect(handed.stock).toEqual(before.stock)
  expect(handed.orders.find((o) => o.id === order.id)?.portions).toEqual(order.portions)
  await choose(page, '演示操作人', 'Demo Chen')
  await click(/A06/)
  await click('提交厨房')
  await expect(dialog).toContainText('素春卷')
  await expect(dialog).not.toContainText('蛋花汤')
  await click('确认提交')
  await click('立即叫起第 2 份')
  await click('确认叫起')
  await click('查看厨房任务')
  await expect(page.locator('.kitchen-progress-card')).toHaveCount(1)
  await expect(page.locator('.kitchen-progress-card')).toContainText('A06')
  await expect(page.locator('.kitchen-progress-card')).toContainText('第 1 批')
  await expect(page.locator('.kitchen-progress-card')).toContainText('第 2 批')
  await expect(page.locator('.kitchen-progress-card')).toContainText('第 3 批')
  await shoot(page, info, 'kitchen-after-move')
  const final = await store.read()
  expect(final.tasks).toMatchObject([
    { tableId: 'A03', batchNo: 1 },
    { tableId: 'A06', batchNo: 2, portionId: order.portions[2]!.id },
    { tableId: 'A06', batchNo: 3, portionId: order.portions[1]!.id, seatNo: 2 },
  ])
  expect(final.orders.find((o) => o.id === order.id)?.check?.due).toBe(2040)
})

test('M4.2 T05 · competing terminal seats the target before the move commits', async ({
  page,
  store,
  context,
}, info) => {
  const peer = await context.newPage()
  const gate = Promise.withResolvers<void>()
  try {
    await openTable(page, /A03/)
    await button(page, '桌台').click()
    await peer.goto(store.url)
    await previewMove(page)
    await page.route(
      '**/api/commands',
      async (route) => {
        await gate.promise
        await route.continue()
      },
      { times: 1 },
    )
    const pending = page.waitForRequest('**/api/commands')
    const result = page.waitForResponse('**/api/commands')
    await button(page, '确认转桌').click()
    await pending
    await openTable(peer, /A06/)
    gate.resolve()
    expect((await result).status()).toBe(409)
    await expect(button(page, '确认转桌')).toBeDisabled()
    await expect(page.getByRole('dialog')).toContainText('桌台已变化')
    await shoot(page, info, 'target-occupied')
    const final = await store.read()
    expect(final.dining?.sessions.map((s) => s.tableId).sort()).toEqual(['A03', 'A06'])
    expect(final.audit.filter((entry) => entry.kind === 'moveTable')).toMatchObject([
      { outcome: 'failure' },
    ])
  } finally {
    gate.resolve()
    await peer.close()
  }
})

test('M4.2 H03 H04 H06 · approval rules, assisted entry and sales attribution', async ({
  page,
  store,
}, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  const dialog = page.getByRole('dialog')
  const actor = (name: string) => choose(page, '演示操作人', name)
  const settings = async (handoff: string, assistance: string, credit = '按菜品归属') => {
    await click('设置')
    await click('营业设置')
    await choose(page, '交接审批', handoff)
    await choose(page, '协助权限', assistance)
    await choose(page, '业绩归属', credit)
    const response = page.waitForResponse('**/api/commands')
    await click('保存服务规则')
    expect((await response).ok()).toBe(true)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  const handoff = async (next: string, approval: string) => {
    await click('服务员交接')
    await dialog.getByLabel('A03', { exact: true }).check()
    await choose(page, '接收服务员', next)
    await expect(button(page, '确认交接')).toBeDisabled()
    await dialog.getByRole('checkbox', { name: new RegExp(approval) }).check()
    await click('确认交接')
    await expect(dialog).toHaveCount(0)
    expect((await store.read()).dining?.sessions[0]?.server).toBe(next)
  }

  await openTable(page, /A03/)
  await click('桌台')
  await actor('Demo Front')
  await click(/A03/)
  await click(/T01/)
  await expect(button(page, '编辑第 1 份')).toBeVisible()
  const original = (await store.read()).orders[0]!
  expect(original.portions).toMatchObject([
    { originTableId: 'A03', enteredBy: 'Demo Front', creditedTo: 'Demo Lin' },
  ])
  await click('桌台')
  await actor('Demo Lin')
  await settings('接收人确认', '仅负责人')
  await handoff('Demo Chen', '接收人确认')
  await actor('Demo Front')
  await click(/A03/)
  await expect(button(page, /T01/)).toBeDisabled()
  await click('桌台')
  await actor('Demo Chen')
  await settings('经理批准', '批准后协助')
  await handoff('Demo Wu', '演示经理批准')
  await actor('Demo Front')
  await click(/A03/)
  await expect(button(page, /T01/)).toBeDisabled()
  await choose(page, '协助批准人', 'Demo Wu')
  await expect(button(page, /T01/)).toBeEnabled()
  await shoot(page, info, 'assisted-entry')
  await click(/T01/)
  await expect(button(page, '编辑第 2 份')).toBeVisible()
  const final = await store.read()
  expect(final.orders[0]).toMatchObject({
    id: original.id,
    originalServer: 'Demo Lin',
    server: 'Demo Wu',
    total: 500,
    portions: [
      { id: original.portions[0]!.id, enteredBy: 'Demo Front', creditedTo: 'Demo Lin' },
      { enteredBy: 'Demo Front', creditedTo: 'Demo Wu' },
    ],
  })
  expect(final.service).toMatchObject({ handoff: 'manager', assistance: 'approval', credit: 'item' })
  await actor('Demo Wu')
  await click('提交厨房')
  await click('确认提交')
  await expect(button(page, '现金结账')).toBeEnabled()
  await actor('Demo Front')
  await click('现金结账')
  await click('正好')
  await click('确认收款')
  await expect(button(page, /A03/)).toContainText('待清台')
  const paidOrder = (await store.read()).orders[0]!
  expect(paidOrder.payment).toMatchObject({ paid: 500, collectedBy: 'Demo Front' })
  await click('订单')
  await page.getByLabel('订单范围').selectOption('all')
  await page.locator('summary').click()
  const credit = page.getByRole('region', { name: '业绩归属', exact: true })
  await expect(credit).toContainText('业绩归属 · 按菜品归属')
  await expect(credit.locator('span')).toHaveText(['Demo Lin $2.50', 'Demo Wu $2.50'])
  await shoot(page, info, 'credit-by-portion')
  await actor('Demo Chen')
  for (const [rule, owner] of [
    ['原服务员', 'Demo Lin'],
    ['最后负责人', 'Demo Wu'],
  ] as const) {
    await settings('经理批准', '批准后协助', rule)
    await expect(credit).toContainText('业绩归属 · ' + rule)
    await expect(credit.locator('span')).toHaveText([owner + ' $5.00'])
    expect((await store.read()).orders[0]).toEqual(paidOrder)
  }
})

test('M4.2 H05 · reconcile lost cash after a second terminal hands off the settled table', async ({
  page,
  store,
  browser,
}) => {
  await openTable(page, /A03/)
  for (const action of [/T01/, '提交厨房', '确认提交', '现金结账', '正好'])
    await button(page, action).click()
  await page.route(
    '**/api/commands',
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await button(page, '确认收款').click()
  await expect(button(page, '用原命令重试').first()).toBeVisible()
  await page.reload()
  await expect(button(page, '服务员交接')).toBeDisabled()
  await expect(button(page, '用原命令重试')).toBeEnabled()
  const before = await store.read()
  const other = await browser.newPage({ viewport: page.viewportSize() })
  try {
    await other.goto(store.url)
    await button(other, '服务员交接').click()
    const dialog = other.getByRole('dialog')
    await dialog.getByLabel('A03', { exact: true }).check()
    await expect(dialog).toContainText('已付锁定')
    await choose(other, '接收服务员', 'Demo Wu')
    await button(other, '确认交接').click()
    await expect(dialog).toHaveCount(0)
  } finally {
    await other.close()
  }
  await button(page, '用原命令重试').click()
  await expect(button(page, '用原命令重试')).toHaveCount(0)
  const result = await store.read()
  expect(result.orders[0]?.payment).toEqual(before.orders[0]?.payment)
  expect(result.orders[0]?.payment).toMatchObject({ paid: 250, tableId: 'A03', collectedBy: 'Demo Lin' })
  expect(result.dining?.sessions).toMatchObject([{ server: 'Demo Wu', paid: 250 }])
  expect(result.audit.filter((a) => a.kind === 'cash')).toHaveLength(1)
  expect(result.tasks).toEqual(before.tasks)
  expect(result.stock).toEqual(before.stock)
})
