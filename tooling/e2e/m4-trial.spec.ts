import { expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type * as Pricing from '../../packages/pricing/src/index.ts'
import { test, button, shoot, choose } from './service-fixture.ts'
import { confirmTable } from './dining.ts'

test.use({ hasTouch: true })
test('M4 E01-C · cancel then confirm a table join and reopen both original orders after restart', async ({
  page,
  store,
}, info) => {
  const pricing = '../../packages/pricing/dist/index.js'
  const { demoMenu }: typeof Pricing = await import(pricing)
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  for (const [code, price] of Object.entries({ D12: 1000, D18: 1100, T01: 1200, A01: 1300, C12: 1201 }))
    menu.products.find((p) => p.code === code)!.base = price
  const res = await page.request.post(store.url + '/api/commands', {
    data: {
      kind: 'activate',
      terminal: 'POS-TRIAL',
      commandId: randomUUID(),
      revision: (await store.read()).catalog.revision,
      reason: 'E01-C',
      approvedBy: 'Demo Chen',
      menu,
    },
  })
  expect(await res.json()).toMatchObject({ ok: true })
  await page.reload()
  const tap = (name: string | RegExp) => button(page, name).tap()
  const dialog = page.getByRole('dialog')
  for (const [table, server, first, second] of [
    [/^A03/, 'Demo Lin', /D12/, /D18/],
    [/^A05/, 'Demo Chen', /T01/, /A01/],
  ] as const) {
    await choose(page, '演示操作人', server)
    await tap(table)
    await confirmTable(page, 2)
    for (const name of ['1 号座', first, '2 号座', second, '提交厨房', '确认提交', '桌台'])
      await tap(name)
  }
  await choose(page, '演示操作人', 'Demo Lin')
  const before = await store.read()
  expect(before.tasks).toHaveLength(4)
  const commands: string[] = []
  page.on('request', (r) => {
    if (
      r.method() === 'POST' &&
      r.url().endsWith('/api/commands') &&
      r.postDataJSON().kind === 'mergeTables'
    )
      commands.push(r.postDataJSON().commandId)
  })
  async function preview() {
    await tap('合桌')
    await expect(button(page, '确认合桌')).toBeDisabled()
    await choose(page, '主桌', 'A03')
    await choose(page, '关联桌', 'A05')
    await expect(dialog.getByLabel('统一负责人')).toHaveValue('Demo Lin')
    await expect(dialog).toContainText('在座 4')
    await expect(dialog).toContainText('未收 $46.00')
  }
  await preview()
  await choose(page, '统一负责人', 'Demo Chen')
  await tap('取消')
  await expect(dialog).toHaveCount(0)
  expect(commands).toEqual([])
  const cancelled = await store.read()
  expect(cancelled.groups).toEqual([])
  expect(cancelled.dining).toEqual(before.dining)
  expect(cancelled.audit).toEqual(before.audit)
  await preview()
  await button(page, '确认合桌').press('Enter')
  await expect(dialog).toHaveCount(0)
  expect(commands).toHaveLength(1)
  const merged = await store.read()
  expect(merged.groups).toMatchObject([{ guests: 4, present: 4, due: 4600 }])
  expect(merged.tasks).toEqual(before.tasks)
  await store.restart()
  for (const [table, due, owner] of [
    ['A03', 2100, 'Demo Lin'],
    ['A05', 2500, 'Demo Chen'],
  ] as const) {
    const tile = button(page, new RegExp('^' + table))
    await expect(tile).toContainText('合桌 A03 / A05')
    await expect(tile).toContainText('在座 4 · 累计 4')
    await expect(tile).toContainText('未收 $46.00')
    await tile.tap()
    await expect(dialog).toContainText('$21.00')
    await expect(dialog).toContainText('$25.00')
    await expect(dialog).toContainText('开桌服务员 Demo Chen')
    await tap('进入 ' + table + ' 原单')
    await expect(page.getByText('原单 ' + table + ' · 当前位置 ' + table)).toBeVisible()
    await expect(page.getByText('原桌 ' + table + ' · 1 号座', { exact: true })).toBeVisible()
    await tap('桌台')
    const original = before.orders.find((o) => o.tableId === table)!
    expect(merged.orders.find((o) => o.id === original.id)).toMatchObject({
      check: { due },
      server: 'Demo Lin',
      originalServer: owner,
      portions: original.portions,
    })
  }
  await tap('设置')
  await tap('终端偏好')
  await tap('English')
  await tap('Close')
  await tap(/^A05/)
  await shoot(page, info, 'joined-after-restart')
  await expect(dialog).not.toContainText(/[\u4e00-\u9fff]/)
  await expect(dialog).toContainText('Opening server Demo Chen')
  await expect(dialog).toContainText('Joined tables A03 / A05')
  for (const detail of await dialog.locator('summary').all()) await detail.tap()
  await shoot(page, info, 'joined-seats')
  await expect(dialog).toContainText('A05 · Seat 1 · T01')
  await expect(dialog).toContainText('A03 · Seat 1 · D12')
  await tap('Open A03 Original order')
  await expect(page.getByText('Original order A03 · Current table A03')).toBeVisible()
  await shoot(page, info, 'joined-english-order')
  await expect(button(page, 'Seat 1')).toBeVisible()
  await expect(page.locator('aside')).toContainText('Base · Subtotal')
  const final = await store.read()
  expect(final.groups).toEqual(merged.groups)
  expect(final.tasks).toEqual(before.tasks)
  expect(final.orders).toEqual(merged.orders)
  expect(final.audit.filter((a) => a.kind === 'mergeTables')).toMatchObject([
    { commandId: commands[0], outcome: 'success', actor: 'Demo Lin' },
  ])
})
test('M4 trial · English touch checkout explains hidden pending portions and links to assignment', async ({
  page,
  store,
}, info) => {
  const tap = (label: string | RegExp) => button(page, label).tap()
  await tap('设置')
  await tap('终端偏好')
  await tap('English')
  await page
    .locator('.pref-options')
    .nth(1)
    .getByRole('button', { name: 'English only', exact: true })
    .tap()
  await tap('Close')
  await tap(/A03/)
  await page.getByLabel('Guest count', { exact: true }).fill('6')
  await tap('Open table')
  for (let n = 1; n <= 6; n++) {
    await tap(/T01/)
    await expect(button(page, new RegExp('Edit # ' + n + ' '))).toBeVisible()
  }
  await tap('Send to kitchen')
  await tap('Submit')
  await tap('Split checks')
  await tap('By portion')
  await tap('Confirm split')
  await tap(/A01/)
  await tap(/Edit # 7 /)
  await tap('Hold')
  await tap('Collect checks')
  const modal = page.getByRole('dialog')
  const bill = (n: number) => modal.getByRole('checkbox', { name: 'Check ' + n, exact: true })
  await bill(1).tap()
  await tap('Exact')
  const confirm = button(page, 'Confirm payment')
  await expect(confirm).toBeDisabled()
  await confirm.scrollIntoViewIfNeeded()
  await shoot(page, info, 'blocked-check')
  const link = button(page, 'Review unsent items (1)')
  await expect(link).toBeInViewport()
  await expect(modal.getByText(/Assign unsent items to another check/)).toBeInViewport()
  await link.tap()
  const pending = modal.getByRole('combobox')
  await expect(pending).toBeFocused()
  await expect(pending).toBeInViewport()
  await pending.selectOption({ label: 'Check 2' })
  await expect(bill(1)).not.toBeChecked()
  await bill(2).tap()
  await tap('Exact')
  await expect(confirm).toBeDisabled()
  await expect(link).toBeInViewport()
  await bill(2).tap()
  await bill(1).tap()
  await tap('Exact')
  await tap('Confirm payment')
  await expect(modal).toContainText('$2.50')
  await tap('Back to tables')
  await tap('Server handoff')
  await modal.getByLabel('A03', { exact: true }).tap()
  await modal.getByLabel('Receiving server').selectOption({ label: 'Demo Wu' })
  await expect(modal).toContainText('Paid and locked')
  await expect(modal).not.toContainText(/Insufficient|\b1 (tables|minutes|portions)/)
  await expect(modal).not.toContainText(/[\u4e00-\u9fff]/)
  await shoot(page, info, 'handoff-touch')
  await tap('Confirm handoff')
  await expect(modal).toHaveCount(0)
  expect((await store.read()).dining?.sessions).toMatchObject([{ server: 'Demo Wu', paid: 250 }])
})

test('M4 trial · English touch table clearing shows elapsed time and supports cancellation', async ({
  page,
  store,
}, info) => {
  const tap = (label: string | RegExp) => button(page, label).tap()
  await tap('设置')
  await tap('终端偏好')
  await tap('English')
  await tap('Close')
  await tap(/A05/)
  await page.getByLabel('Guest count', { exact: true }).fill('2')
  await tap('Open table')
  for (const name of [/T01/, 'Send to kitchen', 'Submit', 'Cash payment', 'Exact', 'Confirm payment'])
    await tap(name)
  await expect(button(page, /A05/)).toContainText('To clear')
  await expect(button(page, /Kitchen queue/)).toContainText(/1 item\b/)
  await tap(/A05/)
  const modal = page.getByRole('dialog')
  await expect(modal).toContainText('Last payment')
  await expect(modal).toContainText('Less than a minute')
  await expect(modal).not.toContainText(/[\u4e00-\u9fff]/)
  await shoot(page, info, 'clear-table-touch')
  await tap('Close')
  await tap('Clear tables')
  await modal.getByLabel('A05', { exact: true }).tap()
  await tap('Cancel')
  await expect(button(page, /A05/)).toContainText('To clear')
  await tap('Clear tables')
  await modal.getByLabel('A05', { exact: true }).tap()
  await shoot(page, info, 'clear-batch-touch')
  await tap('Confirm clearing')
  await expect(button(page, /A05/)).toContainText('Free')
  expect((await store.read()).dining?.sessions).toHaveLength(0)
})

test('M4 trial · merge fully discounted portions into a positive check before confirming', async ({
  page,
  store,
}, info) => {
  const tap = (label: string | RegExp) => button(page, label).tap()
  async function approve() {
    await page.getByLabel('操作原因').fill('优惠测试')
    await page.getByLabel('演示经理批准').check()
  }
  await tap('菜单管理')
  await page.getByLabel('税率（基点）').fill('0')
  await tap('试算与激活')
  await approve()
  await tap('激活此版本')
  await tap(/A03/)
  await page.getByLabel('用餐人数', { exact: true }).fill('2')
  await tap('确认开桌')
  for (const name of [/T01/, /A01/, '提交厨房', '确认提交', '优惠']) await tap(name)
  await page.getByLabel('优惠值').fill('744')
  await approve()
  await tap('确认优惠')
  await tap('分账')
  await tap('按份分账')
  await expect(button(page, '确认分账')).toBeDisabled()
  await expect(page.getByRole('dialog')).toContainText('请将零元账单合入有应收的账单')
  await expect(button(page, '保存进度')).toBeEnabled()
  await shoot(page, info, 'zero-bill')
  await tap('合为一账')
  await tap('确认分账')
  await tap('按账收款')
  await page.getByRole('checkbox', { name: /账单 \d+$/ }).check()
  await tap('正好')
  await tap('确认收款')
  await expect(button(page, /A03/)).toContainText('待清台')
  expect((await store.read()).settlements).toMatchObject([
    { paid: 1, bills: [{ subtotal: 745, discount: 744, total: 1 }] },
  ])
})
