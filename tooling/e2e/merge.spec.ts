import { expect, type Page } from '@playwright/test'
import { test, button, choose, openTable, shoot } from './service-fixture.ts'

test.use({ hasTouch: true })

const tile = (page: Page, table: string) =>
  page.locator('.table-tile').filter({ has: page.locator('.table-id', { hasText: table }) })

async function previewMerge(page: Page) {
  await expect(button(page, '合桌')).toBeVisible()
  await button(page, '合桌').press('Enter')
  await choose(page, '主桌', 'A03')
  await choose(page, '关联桌', 'A05')
  await expect(button(page, '确认合桌')).toBeEnabled()
}

async function confirmMerge(page: Page) {
  await button(page, '确认合桌').tap()
  for (const table of ['A03', 'A05']) {
    await expect(tile(page, table)).toContainText('合桌 A03 / A05')
  }
}

async function send(page: Page) {
  await button(page, '提交厨房').click()
  await button(page, '确认提交').click()
  await expect(button(page, '现金结账')).toBeEnabled()
}

test('M4.3 T06 T10 H01 H02 · preserve original orders through group handoff and release', async ({
  page,
  store,
}, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  const dialog = page.getByRole('dialog')
  for (const [table, staff] of [
    [/A03/, 'Demo Lin'],
    [/A05/, 'Demo Chen'],
  ] as const) {
    await choose(page, '演示操作人', staff)
    await openTable(page, table)
    await click(/T01/)
    await expect(button(page, '编辑第 1 份')).toBeVisible()
    await click('1 号座')
    await click(/A01/)
    await send(page)
    await click('桌台')
  }
  await openTable(page, /A06/)
  await click('桌台')
  const before = await store.read()
  expect(before.tasks).toHaveLength(4)
  await previewMerge(page)
  await expect(page.getByLabel('统一负责人', { exact: true })).toHaveValue('Demo Lin')
  await choose(page, '统一负责人', 'Demo Chen')
  await shoot(page, info, 'merge-preview')
  await confirmMerge(page)
  for (const table of ['A03', 'A05']) {
    await expect(tile(page, table)).toContainText('在座 6 · 累计 6')
    await expect(tile(page, table)).toContainText('未收 $14.90')
  }
  await shoot(page, info, 'linked-tables')
  const merged = await store.read()
  expect(merged.groups).toMatchObject([{ guests: 6, present: 6, due: 1490 }])
  await choose(page, '桌图视图', '服务员')
  for (const table of ['A03', 'A05']) await expect(tile(page, table)).toContainText('Demo Chen')
  await click('服务员交接')
  await dialog.getByLabel('A03', { exact: true }).check()
  await expect(dialog.getByLabel('A05', { exact: true })).toBeChecked()
  await dialog.getByLabel('A06', { exact: true }).check()
  await choose(page, '接收服务员', 'Demo Wu')
  await shoot(page, info, 'group-handoff')
  await click('确认交接')
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await choose(page, '桌图视图', '服务员')
  for (const table of ['A03', 'A05', 'A06']) await expect(tile(page, table)).toContainText('Demo Wu')
  const handed = await store.read()
  expect(handed.groups).toEqual(merged.groups)
  expect(handed.tasks).toEqual(before.tasks)
  expect(handed.tickets).toEqual(before.tickets)
  expect(handed.stock).toEqual(before.stock)
  for (const table of ['A03', 'A05']) {
    const original = before.orders.find((o) => o.tableId === table)!
    expect(original.portions).toMatchObject([
      { originTableId: table, seatNo: null },
      { originTableId: table, seatNo: 1 },
    ])
    expect(handed.orders.find((o) => o.id === original.id)).toMatchObject({
      portions: original.portions,
      check: original.check,
      server: 'Demo Wu',
    })
  }
  await choose(page, '演示操作人', 'Demo Wu')
  await tile(page, 'A03').tap()
  await expect(button(page, '进入 A03 原单')).toBeVisible()
  await shoot(page, info, 'group-orders')
  await click('进入 A05 原单')
  await expect(page.getByText(/原单 A05 · 当前位置 A05/)).toBeVisible()
  await click('桌台')
  await tile(page, 'A05').tap()
  await click('进入 A03 原单')
  await click('1 号座')
  await click(/T01/)
  await send(page)
  await click('桌台')
  await tile(page, 'A05').tap()
  await click('解除合桌')
  await expect(dialog.getByLabel('A03 负责人', { exact: true })).toHaveValue('Demo Lin')
  await expect(dialog.getByLabel('A05 负责人', { exact: true })).toHaveValue('Demo Chen')
  await choose(page, 'A03 负责人', 'Demo Wu')
  await shoot(page, info, 'restore-servers')
  let attempts = 0
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/commands')) attempts++
  })
  await button(page, '确认解除').dblclick()
  await expect(dialog).toHaveCount(0)
  expect(attempts).toBe(1)
  const final = await store.read()
  expect(final.groups).toEqual([])
  expect(final.dining?.sessions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        tableId: 'A03',
        groupId: null,
        guests: 3,
        originalServer: 'Demo Lin',
        server: 'Demo Wu',
      }),
      expect.objectContaining({
        tableId: 'A05',
        groupId: null,
        guests: 3,
        originalServer: 'Demo Chen',
        server: 'Demo Chen',
      }),
    ]),
  )
  expect(final.orders.find((o) => o.tableId === 'A03')?.check?.due).toBe(995)
  expect(final.orders.find((o) => o.tableId === 'A05')?.check?.due).toBe(745)
  expect(final.tasks).toHaveLength(5)
  expect(final.tasks.at(-1)).toMatchObject({ tableId: 'A03', seatNo: 1 })
})

async function openPair(page: Page) {
  for (const table of [/A03/, /A05/]) {
    await openTable(page, table)
    await button(page, '桌台').click()
  }
}

test('M4.3 T11 · unresolved shared food blocks separation', async ({ page, store }, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  await openPair(page)
  await previewMerge(page)
  await confirmMerge(page)
  await tile(page, 'A03').click()
  await click('进入 A05 原单')
  await page.getByLabel('跨桌共享', { exact: true }).check()
  await click(/T01/)
  await expect(button(page, '确认归属')).toBeVisible()
  await click('提交厨房')
  await click('确认提交')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, '现金结账')).toBeDisabled()
  await click('桌台')
  await tile(page, 'A05').click()
  await click('解除合桌')
  await expect(page.getByRole('dialog')).toContainText('跨桌共享菜须先确认归属')
  await expect(button(page, '确认解除')).toBeDisabled()
  await shoot(page, info, 'unresolved-share')
  await click('取消')
  const pending = (await store.read()).orders.find((o) => o.tableId === 'A05')!.portions[0]!
  expect(pending.shared).toBe(true)
  await tile(page, 'A03').click()
  await click('进入 A05 原单')
  await click('确认归属')
  await expect(button(page, '确认归属')).toHaveCount(0)
  await expect(button(page, '现金结账')).toBeEnabled()
  await click('桌台')
  await tile(page, 'A03').click()
  await click('解除合桌')
  await click('确认解除')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const final = await store.read()
  expect(final.groups).toEqual([])
  expect(final.orders.find((o) => o.tableId === 'A05')).toMatchObject({
    check: { due: 250 },
    portions: [{ id: pending.id, shared: false, originTableId: 'A05' }],
  })
  expect(final.tasks).toMatchObject([{ portionId: pending.id, tableId: 'A05' }])
})

test('M4.3 D04 D05 F10 · retry partial release after another terminal reseats the table', async ({
  page,
  browser,
  store,
}, info) => {
  const click = (name: string | RegExp) => button(page, name).click()
  const dialog = page.getByRole('dialog')
  await openTable(page, /A03/)
  await click('桌台')
  await openTable(page, /A05/)
  await click('2 号座')
  await click(/C12/)
  await click(/蛋花汤/)
  await click(/加入订单.*12.95/)
  await click('编辑第 1 份')
  await click('暂缓送厨')
  await expect(button(page, '恢复第 1 份')).toBeVisible()
  const origin = (await store.read()).orders.find((o) => o.tableId === 'A05')!
  const held = origin.portions[0]!
  expect(held.heldAt).toBeTruthy()
  await click('桌台')
  await previewMerge(page)
  await confirmMerge(page)
  await tile(page, 'A03').click()
  await click('进入 A03 原单')
  await click('调整人数')
  await click('顾客离开')
  await page.getByLabel('人数变更', { exact: true }).fill('3')
  await click('确认调整')
  await expect(dialog).toHaveCount(0)
  await click('桌台')
  await expect(tile(page, 'A05')).toContainText('在座 3 · 累计 6')
  await tile(page, 'A05').click()
  await click('部分腾桌')
  await choose(page, '腾出桌台', 'A05')
  await expect(button(page, '确认腾桌')).toBeDisabled()
  await choose(page, '保留桌台', 'A03')
  await expect(dialog).toContainText(held.id)
  await shoot(page, info, 'vacate-preview')
  await page.route(
    '**/api/commands',
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await click('确认腾桌')
  await expect(button(page, '用原命令重试').first()).toBeVisible()
  await page.reload()
  await expect(button(page, '用原命令重试')).toBeEnabled()
  const vacated = await store.read()
  expect(vacated.vacancies).toMatchObject([{ tableId: 'A05' }])
  expect(vacated.groups).toMatchObject([{ tableIds: ['A03'], guests: 6, present: 3 }])
  expect(vacated.orders.find((o) => o.id === origin.id)?.portions).toEqual([held])
  const peer = await browser.newPage({ viewport: page.viewportSize(), hasTouch: true })
  try {
    await peer.goto(store.url)
    await expect(tile(peer, 'A05')).toContainText('待清台')
    await tile(peer, 'A05').tap()
    await shoot(peer, info, 'vacancy-cleanup')
    await button(peer, '确认清台').click()
    await expect(tile(peer, 'A05')).toContainText('空闲')
    await openTable(peer, /A05/)
  } finally {
    await peer.close()
  }
  const reseated = await store.read()
  const fresh = reseated.dining!.sessions.find((s) => s.tableId === 'A05')!
  expect(fresh.groupId).toBeNull()
  expect(fresh.orderId).not.toBe(origin.id)
  expect(reseated.orders.find((o) => o.id === fresh.orderId)?.portions).toEqual([])
  await click('用原命令重试')
  await expect(button(page, '用原命令重试')).toHaveCount(0)
  const retried = await store.read()
  expect(retried.dining).toEqual(reseated.dining)
  expect(retried.orders).toEqual(reseated.orders)
  expect(retried.audit.filter((a) => a.kind === 'vacateTable')).toMatchObject([{ outcome: 'success' }])
  await tile(page, 'A03').click()
  await expect(button(page, '部分腾桌')).toBeDisabled()
  await click('进入 A05 原单')
  await expect(page.getByText(/原单 A05 · 当前位置 A03/)).toBeVisible()
  await click('立即叫起第 1 份')
  await click('确认叫起')
  await expect(button(page, '现金结账')).toBeEnabled()
  const final = await store.read()
  expect(final.tasks).toMatchObject([{ portionId: held.id, tableId: 'A03', seatNo: 2 }])
  expect(final.orders.find((o) => o.id === fresh.orderId)?.portions).toEqual([])
  await click('桌台')
  await tile(page, 'A03').click()
  await click('解除合桌')
  await expect(button(page, '确认解除')).toBeDisabled()
  await expect(dialog.getByLabel('A05 恢复桌台').locator('option[value="A05"]')).toHaveCount(0)
  await choose(page, 'A05 恢复桌台', 'A06')
  await shoot(page, info, 'restore-location')
  await click('确认解除')
  await expect(dialog).toHaveCount(0)
  const restored = await store.read()
  expect(restored.groups).toEqual([])
  expect(restored.dining?.sessions.find((s) => s.tableId === 'A05')).toEqual(fresh)
  expect(restored.dining?.sessions.find((s) => s.tableId === 'A06')?.orderId).toBe(origin.id)
  expect(restored.tasks).toEqual(final.tasks)
})

test('M4.3 F01 · competing terminal changes a target before merge commits', async ({
  page,
  store,
  context,
}, info) => {
  const peer = await context.newPage()
  const gate = Promise.withResolvers<void>()
  try {
    await openPair(page)
    await peer.goto(store.url)
    await previewMerge(page)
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
    await button(page, '确认合桌').click()
    await pending
    await tile(peer, 'A05').click()
    await button(peer, /T01/).click()
    await expect(button(peer, '编辑第 1 份')).toBeVisible()
    const changed = await store.read()
    gate.resolve()
    expect((await result).status()).toBe(409)
    await expect(button(page, '确认合桌')).toBeDisabled()
    await expect(page.getByRole('dialog')).toContainText('桌台已变化')
    await shoot(page, info, 'stale-merge')
    const final = await store.read()
    expect(final.groups).toEqual([])
    expect(final.dining).toEqual(changed.dining)
    expect(final.orders).toEqual(changed.orders)
    expect(final.audit.filter((a) => a.kind === 'mergeTables')).toMatchObject([{ outcome: 'failure' }])
  } finally {
    gate.resolve()
    await peer.close()
  }
})
