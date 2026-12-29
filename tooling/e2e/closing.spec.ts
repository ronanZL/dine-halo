import { expect, type Page } from '@playwright/test'
import { test, button, openTable, shoot } from './service-fixture.ts'

test.use({ hasTouch: true })
const clicker = (p: Page) => (name: string | RegExp) => button(p, name).click()
const review = (p: Page) => p.getByRole('checkbox', { name: /已核对全部待清台桌/ })
test('M4.7 D07 D10 · locate a hold, void an empty table and clear two tables only on close', async ({
  page,
  store,
}, info) => {
  const click = clicker(page)
  const modal = page.getByRole('dialog')
  await openTable(page, /A03/)
  await click(/T01/)
  await click('编辑第 1 份')
  await click('暂缓送厨')
  await expect(button(page, '恢复第 1 份')).toBeVisible()
  await click('桌台')
  await click('营业')
  await click('日结')
  await expect(modal).toContainText('暂缓')
  await expect(button(page, '确认日结')).toBeDisabled()
  await click(/处理 A03/)
  await click('恢复第 1 份')
  for (const table of ['A03', 'A05']) {
    if (table === 'A05') {
      await openTable(page, /A05/)
      await click(/T01/)
    }
    await click('提交厨房')
    await click('确认提交')
    await click('现金结账')
    await click('正好')
    await click('确认收款')
    await expect(button(page, new RegExp(table))).toContainText('待清台')
  }
  await openTable(page, /A06/)
  await click('桌台')
  await click('营业')
  await click('日结')
  await expect(button(page, '确认日结')).toBeDisabled()
  await click(/处理 A06/)
  await click('撤销空桌')
  await expect(button(page, /A06/)).toContainText('空闲')
  await click('营业')
  await click('日结')
  await expect(button(page, '确认日结')).toBeDisabled()
  await expect(modal).toContainText('A03')
  await expect(modal).toContainText('A05')
  await review(page).check()
  await shoot(page, info, 'close-preview')
  await click('关闭')
  const before = await store.read()
  expect(before.dining?.sessions).toHaveLength(2)
  expect(before.days[0]?.closed).toBeNull()
  await click('日结')
  await expect(review(page)).not.toBeChecked()
  await review(page).check()
  await click('确认日结')
  await expect(page.getByText(/已日结/)).toBeVisible()
  const state = await store.read()
  expect(state.dining?.sessions).toHaveLength(0)
  expect(state.days[0]?.report).toMatchObject({
    orders: 2,
    net: 500,
    metrics: { guests: 6, emptyVoids: 1, payments: 2 },
  })
  await page.getByText('批次明细', { exact: true }).click()
  for (const o of state.orders.filter((o) => o.payment))
    await expect(page.locator('article')).toContainText(o.payment!.id)
  await shoot(page, info, 'close-report')
})

test('M4.7 D08 · review the last return before settling without a zero payment', async ({
  page,
  store,
}, info) => {
  const click = clicker(page)
  await openTable(page, /A03/)
  await click(/T01/)
  await click(/A01/)
  await click('提交厨房')
  await click('确认提交')
  await click('分账')
  await click('按份分账')
  await click('确认分账')
  await click('按账收款')
  await page.getByRole('checkbox', { name: '账单 1', exact: true }).check()
  await click('正好')
  await click('确认收款')
  await expect(page.getByRole('dialog')).toContainText('本次净收 $2.50')
  await click('返回点餐')
  await click('编辑第 2 份')
  await click('退菜')
  const modal = page.getByRole('dialog')
  for (const label of ['有效销售 $2.50', '实收 $2.50', '退菜 $4.95', '剩余未付 $0.00'])
    await expect(modal).toContainText(label)
  await page.getByLabel('操作原因').fill('演示退菜')
  const approve = page.getByLabel('演示经理批准', { exact: true })
  if (await approve.isVisible()) await approve.check()
  await expect(button(page, '确认退菜')).toBeDisabled()
  await page.getByLabel('已核对实收与退菜').check()
  await shoot(page, info, 'last-return')
  await click('确认退菜')
  await expect(button(page, /A03/)).toContainText('待清台')
  await click('营业')
  await click('日结')
  await review(page).check()
  await click('确认日结')
  await expect(page.getByText(/已日结/)).toBeVisible()
  const state = await store.read()
  expect(state.settlements).toHaveLength(1)
  expect(state.days[0]?.report).toMatchObject({
    net: 250,
    metrics: { payments: 1, returns: 1, returnAmount: 495 },
  })
  await page.getByText('批次明细', { exact: true }).click()
  await expect(page.locator('article')).toContainText(state.settlements![0]!.id)
})

test('M4.7 F09 · stale preview cannot close, replay after lost acknowledgement seals one report', async ({
  page,
  context,
  store,
}) => {
  const click = clicker(page)
  await click('营业')
  await click('日结')
  const peer = await context.newPage()
  await peer.goto(store.url)
  await openTable(peer, /A03/)
  await button(peer, '撤销空桌').click()
  await expect(button(peer, /A03/)).toContainText('空闲')
  await peer.close()
  await expect(page.getByRole('dialog')).toContainText('营业数据已更新')
  await expect(button(page, '确认日结')).toBeDisabled()
  await expect(page.getByRole('dialog')).not.toContainText('A03')
  await click('重新核对')
  await page.route(
    '**/api/commands',
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await click('确认日结')
  await expect(button(page, '用原命令重试').first()).toBeVisible()
  const before = await store.read()
  expect(before.days[0]?.report).toBeTruthy()
  await store.restart()
  await click('用原命令重试')
  await expect(button(page, '用原命令重试')).toHaveCount(0)
  expect((await store.read()).days).toEqual(before.days)
})

test('M4.7 D07 · unfinished merged checks and unresolved cash block closing', async ({
  page,
  context,
  store,
}, info) => {
  const click = clicker(page)
  const modal = page.getByRole('dialog')
  for (const table of [/A05/, /A03/]) {
    await openTable(page, table)
    await click(/T01/)
    await click('提交厨房')
    await click('确认提交')
    if (table.source === 'A05') await click('桌台')
  }
  await click('分账')
  await click('跨桌合账')
  await modal.getByLabel('A05', { exact: true }).check()
  await click('加入合账')
  await click('合为一账')
  await click('保存进度')
  await click('桌台')
  await click('营业')
  await click('日结')
  for (const label of ['跨桌未结', '分账未完成', 'A03', 'A05']) await expect(modal).toContainText(label)
  await expect(button(page, '确认日结')).toBeDisabled()
  await shoot(page, info, 'linked-blockers')
  await click(/处理 A03/)
  await click('分账')
  await click('确认分账')
  await click('按账收款')
  await modal.getByRole('checkbox', { name: /账单 \d+$/ }).check()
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
  await page.reload()
  await click('营业')
  await click('日结')
  await expect(modal).toContainText('收款待核实')
  await expect(button(page, '核对现金回执')).toHaveCount(0)
  await expect(review(page)).toBeDisabled()
  await expect(button(page, '确认日结')).toBeDisabled()
  const peer = await context.newPage()
  await peer.goto(store.url)
  await button(peer, '营业').click()
  await button(peer, '日结').click()
  await expect(peer.getByRole('dialog')).toContainText((await store.read()).settlements![0]!.id)
  await expect(button(peer, '确认日结')).toBeDisabled()
  await expect(button(peer, '核对现金回执')).toBeDisabled()
  await peer.close()
  await click('关闭')
  await click('堂食')
  await click(/A03/)
  await expect(button(page, '确认清台')).toBeDisabled()
  await modal.getByRole('button', { name: '用原命令重试' }).click()
  await expect(button(page, '用原命令重试')).toHaveCount(0)
  await click('营业')
  await click('日结')
  await review(page).check()
  await click('确认日结')
  await expect(page.getByText(/已日结/)).toBeVisible()
  const state = await store.read()
  expect(state.days[0]?.report).toMatchObject({
    net: 500,
    metrics: { payments: 1, checks: 1, joins: 1 },
  })
  await page.getByText('批次明细', { exact: true }).click()
  await page.getByText('收款记录', { exact: true }).scrollIntoViewIfNeeded()
  await shoot(page, info, 'linked-receipt')
})

test('M4.7 D07 · reconcile a lost cash receipt on another terminal after checking payment ID', async ({
  page,
  store,
  context,
}, info) => {
  const click = clicker(page)
  await openTable(page, /A03/)
  await click(/T01/)
  await click('提交厨房')
  await click('确认提交')
  await click('现金结账')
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
  const peer = await context.newPage()
  const press = clicker(peer)
  await peer.goto(store.url)
  await press(/A03/)
  await expect(button(peer, '确认清台')).toBeDisabled()
  await press('关闭')
  await press('营业')
  await press('日结')
  const modal = peer.getByRole('dialog')
  await expect(modal).toContainText((await store.read()).orders[0]!.payment!.id)
  await expect(modal).toContainText('实收 $2.50')
  await expect(button(peer, '确认日结')).toBeDisabled()
  await expect(button(peer, '核对现金回执')).toBeDisabled()
  await peer.getByLabel('已核对收款流水与实收现金').check()
  await shoot(peer, info, 'confirm-cash')
  await press('核对现金回执')
  await expect(modal).not.toContainText('收款待核实')
  await press('关闭')
  await press('日结')
  await review(peer).check()
  await press('确认日结')
  await expect(peer.getByText(/已日结/)).toBeVisible()
  await peer.close()
  await button(page, '用原命令重试').first().click()
  await expect(button(page, '用原命令重试')).toHaveCount(0)
  expect((await store.read()).days[0]?.report).toMatchObject({ net: 250, metrics: { payments: 1 } })
})
