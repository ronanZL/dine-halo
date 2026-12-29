import { confirmTable, enableAutoClear } from './dining.ts'
import { test, expect, type Page } from '@playwright/test'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync } from 'node:fs'
import type { State } from '../../packages/contracts/src/index.ts'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })

test('A02 A14 A15 A22 keyboard, draft, selling controls and cash', async ({ page }, info) => {
  const dir = join(process.cwd(), '.local', 'test')
  mkdirSync(dir, { recursive: true })
  const app = await createServer({ dbPath: join(mkdtempSync(join(dir, 'tax-')), 'store.sqlite') })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const read = async (): Promise<State> => (await page.request.get(pos.url + '/api/state')).json()
  const click = (name: string | RegExp) => button(page, name).click()
  const approve = async (name: string) => {
    await page.getByLabel('操作原因').fill('松庭演练')
    await page.getByLabel('演示经理批准').check()
    await click(name)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  try {
    await enableAutoClear(page, pos.url)
    await page.goto(pos.url)
    await button(page, '菜单管理').press('Enter')
    await page.getByLabel('税率（基点）').fill('825')
    await page.getByText('换饭模板与版本回退').click()
    await page.getByLabel('午市窗口').fill('* 00:00-24:00')
    await click('试算与激活')
    await approve('保存草稿 · 不激活')
    await page.reload()
    await click('菜单管理')
    await click(/载入已存草稿/)
    await click('试算与激活')
    await approve('激活此版本')
    await click('开启营业日')
    await click(/A03/)
    await confirmTable(page, 2)
    const search = page.getByPlaceholder('菜号 / 中文 / English')
    for (const term of ['C12', 'General', '左宗鸡']) {
      await search.fill(term)
      await expect(button(page, /C12/)).toBeVisible()
    }
    await search.fill('')
    for (const cat of ['热门', '午餐']) {
      await page.getByLabel('菜单分类').selectOption(cat)
      await expect(button(page, /C12/)).toBeVisible()
    }
    for (const action of ['暂停', '恢复']) {
      await click('管理商品 左宗鸡午餐套餐')
      await page.getByRole('dialog').getByLabel('调整', { exact: false }).first().selectOption(action)
      await page.getByLabel('目标').selectOption('option:white')
      await approve('确认调整')
      await click(/C12/)
      if (action === '暂停') {
        await expect(button(page, /白饭/)).toBeDisabled()
        await expect(button(page, /炒饭/)).toHaveAttribute('aria-pressed', 'false')
        await page.keyboard.press('Escape')
      } else {
        await click(/蛋花汤/)
        await click(/加入订单/)
      }
    }
    await click(/C12/)
    await click(/蛋花汤/)
    await click(/炒饭/)
    await click(/加入订单/)
    await click('提交厨房')
    await click('确认提交')
    await click('优惠')
    await page.getByLabel('优惠值').fill('200')
    await approve('确认优惠')
    await click('现金结账')
    await page.getByLabel('收到现金').fill('30')
    await expect(page.getByText('$2.50', { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath('m3-cash.png') })
    await click('确认收款')
    await click('营业')
    await click('日结')
    await click('确认日结')
    await expect(page.getByText(/已日结/)).toBeVisible()
    expect((await read()).days[0]?.report).toMatchObject({
      gross: 2740,
      discount: 200,
      due: 2750,
      change: 250,
    })
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})

test('A05 locate blank or duplicate products and discard only the new row', async ({ page }, info) => {
  const dir = join(process.cwd(), '.local', 'test')
  mkdirSync(dir, { recursive: true })
  const app = await createServer({ dbPath: join(mkdtempSync(join(dir, 'issues-')), 'store.sqlite') })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const click = (name: string | RegExp) => button(page, name).click()
  try {
    await page.goto(pos.url)
    await click('菜单管理')
    await expect(button(page, '移除新品')).toHaveCount(0)
    await page.getByLabel('基础价').fill('1395')
    await click('新建商品')
    await page.getByLabel('商品', { exact: true }).selectOption('0')
    await click('试算与激活')
    await page.getByLabel('操作原因').fill('核对')
    await page.getByLabel('演示经理批准').check()
    const activate = button(page, '激活此版本')
    await expect(activate).toBeDisabled()
    await expect(activate).toHaveAccessibleDescription(/请先修正/)
    await expect(page.getByText('第 10 款 · 未命名商品', { exact: true })).toBeVisible()
    await expect(activate).toBeInViewport({ ratio: 0.95 })
    await page.screenshot({ path: info.outputPath('validation.png') })
    await click(/填写菜号/)
    await expect(page.getByLabel('菜号', { exact: true })).toBeFocused()
    await expect(page.getByLabel('商品', { exact: true })).toHaveValue('9')
    await click('移除新品')
    await click('取消移除')
    await click('试算与激活')
    await click(/基础价须/)
    await expect(page.getByLabel('基础价', { exact: true })).toBeFocused()
    await expect(page.getByLabel('基础价', { exact: true })).toHaveAttribute('aria-invalid', 'true')
    await page.getByLabel('菜号', { exact: true }).fill('c12')
    await click('试算与激活')
    await click(/菜号与第 1 款重复/)
    await click('移除新品')
    await click('确认移除')
    await expect(page.getByLabel('商品', { exact: true }).locator('option')).toHaveCount(9)
    await click('试算与激活')
    await expect(activate).toHaveAccessibleDescription(/经理批准/)
    await page.getByLabel('演示经理批准').check()
    await click('激活此版本')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const state: State = await (await page.request.get(pos.url + '/api/state')).json()
    expect(state.menu[0]?.base).toBe(1395)
    expect(state.menu).toHaveLength(9)
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
