import { expect } from '@playwright/test'
import { test, button, openTable, choose, shoot } from './service-fixture.ts'

test.use({ hasTouch: true })
test('M4.7 H05 · review pending cash, settled allocations, approved discount and holds at handoff', async ({
  page,
  context,
  store,
}, info) => {
  const click = (label: string | RegExp) => button(page, label).click()
  await click('菜单管理')
  await page.getByLabel('税率（基点）').fill('0')
  await click('试算与激活')
  await page.getByLabel('操作原因').fill('交接样单')
  await page.getByLabel('演示经理批准').check()
  await click('激活此版本')
  await openTable(page, /A03/)
  await click(/T01/)
  await click(/A01/)
  await click('提交厨房')
  await click('确认提交')
  await click('优惠')
  await page.getByLabel('优惠范围').selectOption({ index: 2 })
  await page.getByLabel('优惠值').fill('100')
  await page.getByLabel('操作原因').fill('交接优惠测试')
  await page.getByLabel('演示经理批准').check()
  await click('确认优惠')
  await click('分账')
  await click('按份分账')
  await click('确认分账')
  await click(/T01/)
  await click('编辑第 3 份')
  await click('暂缓送厨')
  await expect(button(page, '恢复第 3 份')).toBeVisible()
  await click('按账收款')
  await choose(page, '第 3 份付款归属', '账单 2')
  await page.getByRole('checkbox', { name: '账单 1', exact: true }).check()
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
  const before = await store.read()
  expect(before.settlements).toMatchObject([{ paid: 250 }])
  expect(before.orders[0]!.portions[2]!.heldAt).toBeTruthy()
  const other = await context.newPage()
  await other.goto(store.url)
  await button(other, '服务员交接').click()
  const modal = other.getByRole('dialog')
  await modal.getByLabel('A03', { exact: true }).check()
  await choose(other, '接收服务员', 'Demo Wu')
  for (const text of [
    '收款待核实',
    before.settlements![0]!.id,
    '已付锁定',
    '账单 1',
    '账单 2',
    '未收 $3.95',
    '已收 $2.50',
    '暂缓 1 份',
    '优惠 $1.00',
    '批准人 Demo Chen',
    '交接优惠测试',
    '已送批次 1',
  ])
    await expect(modal).toContainText(text)
  await shoot(other, info, 'handoff-review')
  await button(other, '确认交接').click()
  await expect(modal).toHaveCount(0)
  await other.close()
  await button(page, '用原命令重试').first().click()
  await expect(button(page, '用原命令重试')).toHaveCount(0)
  const after = await store.read()
  expect(after.dining?.sessions[0]?.server).toBe('Demo Wu')
  expect(after.orders[0]?.portions).toEqual(before.orders[0]?.portions)
  expect(after.settlements).toEqual(before.settlements)
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  expect(after.closing?.pending ?? []).toHaveLength(0)
})
