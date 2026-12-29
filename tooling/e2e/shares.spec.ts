import { expect, type Page } from '@playwright/test'
import { test, button, choose, openTable, shoot } from './service-fixture.ts'

test.use({ hasTouch: true })
const dialog = (page: Page) => page.getByRole('dialog')
const bills = (page: Page) => dialog(page).getByRole('article')
const clicker = (page: Page) => (name: string | RegExp) => button(page, name).click()
async function dishes(page: Page) {
  const click = clicker(page)
  await openTable(page, /A03/)
  await click(/T01/)
  await click('1 号座')
  await click(/A01/)
  await click('提交厨房')
  await click('确认提交')
  await expect(dialog(page)).toHaveCount(0)
  await click('分账')
}
const fill = (page: Page, name: string, value: string) =>
  dialog(page).getByLabel(name, { exact: true }).fill(value)

test('M4.5 B04 B05 B20 · allocate once across portions and move the cent before sorting and restarting', async ({
  page,
  store,
}, info) => {
  const click = clicker(page)
  await dishes(page)
  const before = await store.read()
  await button(page, '均分与分摊').tap()
  await fill(page, '付款人数', '2')
  await expect(dialog(page)).toContainText('$3.73')
  await choose(page, '尾差归属', '第 2 账')
  await shoot(page, info, 'share-cent')
  await button(page, '应用分摊').press('Enter')
  await expect(bills(page)).toHaveCount(2)
  await expect(bills(page).first()).toContainText('$3.72')
  await expect(bills(page).last()).toContainText('$3.73')
  await click('撤销')
  await expect(bills(page)).toHaveCount(1)
  await click('重做')
  await click('反向排序')
  await expect(bills(page).first()).toContainText('$3.73')
  await click('确认分账')
  await expect(dialog(page)).toHaveCount(0)
  const after = await store.read()
  expect(after.splits).toMatchObject([
    { confirmed: true, rules: [{ extras: [1] }], bills: [{ total: 372 }, { total: 373 }] },
  ])
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  expect(after.dining!.sessions[0]!.guests).toBe(3)
  await store.restart()
  await click(/A03/)
  await click('分账')
  await expect(bills(page).last()).toContainText('$3.73')
  expect((await store.read()).splits).toEqual(after.splits)
  await shoot(page, info, 'share-restored')
})

test('M4.5 B07 B19 · reject excess fixed amount and distribute the remainder', async ({
  page,
  store,
}, info) => {
  const click = clicker(page)
  await dishes(page)
  await click('均分与分摊')
  await click('高级分摊')
  await click('先指定金额')
  await fill(page, '付款人数', '3')
  await fill(page, '指定金额', '7.46')
  await expect(button(page, '应用分摊')).toBeDisabled()
  await fill(page, '指定金额', '2.45')
  await shoot(page, info, 'share-remainder')
  await click('应用分摊')
  await click('保存进度')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, '现金结账')).toBeDisabled()
  expect((await store.read()).splits).toMatchObject([
    { confirmed: false, bills: [{ total: 245 }, { total: 250 }, { total: 250 }] },
  ])
  await click('分账')
  await click('确认分账')
  await expect(button(page, '现金结账')).toBeEnabled()
})

test('M4.5 B17 B18 B22 · only the selected tea is shared by weight', async ({ page, store }, info) => {
  const click = clicker(page)
  await dishes(page)
  const before = await store.read()
  await dialog(page).getByRole('checkbox', { name: 'A03 第 1 份', exact: true }).check()
  await click('均分与分摊')
  await choose(page, '分摊范围', '选中菜品')
  await click('高级分摊')
  await click('按份额')
  await fill(page, '付款人数', '2')
  await fill(page, '第 1 账份额', '2')
  await fill(page, '第 2 账份额', '1')
  await shoot(page, info, 'share-weights')
  await click('应用分摊')
  await click('确认分账')
  await expect(dialog(page)).toHaveCount(0)
  const final = await store.read()
  expect(final.splits).toMatchObject([
    {
      bills: [
        { total: 662, pieces: [{ total: 167 }] },
        { total: 83, pieces: [{ total: 83 }] },
      ],
    },
  ])
  expect(final.tasks).toEqual(before.tasks)
  expect(final.stock).toEqual(before.stock)
})

test('M4.5 B16 F02 · distinguish people from checks and replay a lost share receipt', async ({
  page,
  store,
}, info) => {
  const click = clicker(page)
  await dishes(page)
  await click('均分与分摊')
  await fill(page, '付款人数', '2')
  await click('指定账单均分')
  await expect(dialog(page)).toContainText('$3.73')
  await click('指定人员均分')
  await fill(page, '第 1 账人数', '2')
  await choose(page, 'A03:1', '第 1 账')
  await expect(dialog(page)).toContainText('$4.97')
  await expect(dialog(page)).toContainText('$2.48')
  await shoot(page, info, 'share-people')
  await click('应用分摊')
  const posts: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/commands')) posts.push(r.postData()!)
  })
  await page.route(
    '**/api/commands',
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await button(page, '确认分账').dblclick()
  const retry = button(page, '用原命令重试')
  await expect(retry.first()).toBeVisible()
  const saved = await store.read()
  expect(posts).toHaveLength(1)
  expect(saved.splits).toMatchObject([
    {
      rules: [{ method: 'selected', targets: [{ value: 2, seats: ['A03:1'] }, { value: 1 }] }],
      bills: [{ total: 497 }, { total: 248 }],
    },
  ])
  await store.restart()
  await retry.click()
  await expect(retry).toHaveCount(0)
  expect(posts).toEqual([posts[0], posts[0]])
  expect((await store.read()).splits).toEqual(saved.splits)
})
