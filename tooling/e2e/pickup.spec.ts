import { test, expect, type Page } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync } from 'node:fs'
import type { State } from '../../packages/contracts/src/index.ts'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })

test.use({ hasTouch: true })
test('P02-P05 P08 P09 P12-P18 paid and unpaid pickup across terminals', async ({
  page,
  context,
}, info) => {
  const dir = join(process.cwd(), '.local', 'test')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(mkdtempSync(join(dir, 'pickup-')), 'store.sqlite')
  const app = await createServer({ dbPath })
  // Keep the test's +30 minute booking within one business day, even near the demo cutoff.
  const fixture = new DatabaseSync(dbPath)
  try {
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/New_York',
        hour: '2-digit',
        hourCycle: 'h23',
      }).format(new Date()),
    )
    fixture.prepare('UPDATE stores SET cutoff=?').run((hour + 12) % 24)
  } finally {
    fixture.close()
  }
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const click = (name: string | RegExp) => button(page, name).click()
  const shot = async (name: string) => {
    await page.screenshot({ path: info.outputPath(name + '.png') })
    expect(
      await page
        .locator('main,.workspace,.modal,.pickup-card')
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
        ),
    ).toEqual([])
  }
  const commands: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/commands')) commands.push(req.postData() ?? '')
  })
  try {
    await page.route('**/api/state', async (route) => {
      const response = await route.fetch()
      const state = await response.json()
      delete state.capabilities.pickup
      await route.fulfill({ response, json: state })
    })
    await page.goto(pos.url)
    await click('取餐')
    await expect(page.getByText(/门店核心服务不支持预约/)).toBeVisible()
    await page.unroute('**/api/state')
    await page.reload()
    await click('取餐')
    await expect(button(page, '新建自取单')).toBeDisabled()
    await click('堂食')
    await click('开启营业日')
    await click('快单')
    await button(page, /自取 Pick Up/).tap()
    const name = page.getByLabel('取餐名', { exact: true })
    await expect(button(page, '保存预约资料')).toBeDisabled()
    await name.fill('周'.repeat(40))
    await page.keyboard.press('Escape')
    await click('放弃资料')
    await button(page, /自取 Pick Up/).press('Enter')
    await name.fill('小林')
    await page.getByLabel(/电话（选填|电话（必填/).fill('2125550138')
    await click('15 分钟')
    await shot('booking')
    await click('保存预约资料')
    await click(/D12/)
    await expect(page.getByRole('heading', { name: /自取.*001/ })).toBeVisible()
    await click(/外带 To Go/)
    await click('取消')
    await click('修改预约')
    await click('20 分钟')
    await click('保存预约资料')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await click('提交厨房')
    await click('确认提交')
    await click('现金结账')
    await page.getByLabel('收到现金').fill('20')
    await click('确认收款')
    await expect(page.getByRole('status').first()).toContainText('5.05')
    await click('取餐')
    await expect(page.locator('.pickup-card')).toContainText('已付款')
    await click('新建自取单')
    await click('电话预约')
    await expect(page.getByLabel('电话（必填）')).toBeVisible()
    await page.getByLabel('取餐名', { exact: true }).fill('小林')
    await page.getByLabel(/电话（选填|电话（必填/).fill('2125550166')
    await click('30 分钟')
    await page.getByLabel(/电话（选填|电话（必填/).fill('12')
    await expect(button(page, '保存预约资料')).toBeDisabled()
    await page.getByLabel(/电话（选填|电话（必填/).fill('2125550166')
    await click('保存预约资料')
    await click(/D18/)
    await click('提交厨房')
    await click('确认提交')
    await expect(button(page, '现金结账')).toBeEnabled()
    await click('厨房')
    await expect(page.locator('.kitchen-progress-card').first()).toContainText('预计')
    await expect(page.locator('main')).not.toContainText('0166')
    await page.clock.setFixedTime(new Date(Date.now() + 25 * 60000))
    await click('取餐')
    await expect(page.locator('.pickup-card')).toHaveCount(2)
    await expect(page.getByText(/已逾时/)).toHaveCount(1)
    await page.clock.setFixedTime(new Date())
    const cards = page.locator('.pickup-card')
    await shot('pickup')
    await page.getByLabel('搜索取餐').fill('2125550138')
    await expect(cards).toHaveCount(1)
    await expect(cards).toContainText('0138')
    await click('联系顾客')
    const dialog = page.getByRole('dialog')
    await expect(dialog).not.toContainText('2125550138')
    await expect(page.getByLabel('搜索取餐')).toHaveValue('(***) ***-0138')
    await shot('contact')
    await expect(button(page, '查看完整号码')).toBeDisabled()
    await page.getByLabel('演示经理批准').check()
    await click('查看完整号码')
    await expect(dialog).toContainText('2125550138')
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (s: string) => {
            if (s !== '2125550138') throw Error('unexpected')
          },
        },
      })
    })
    await click('复制号码')
    await expect(dialog).toContainText('已复制')
    await click('关闭')
    await expect(page.locator('main')).not.toContainText('2125550138')
    await page.getByLabel('搜索取餐').fill('')
    await expect(cards).toHaveCount(2)

    await expect(cards.first()).toContainText('0138')
    await page.getByLabel('订单来源').selectOption('phone')
    await expect(cards).toHaveCount(1)
    await page.getByLabel('付款状态').selectOption('paid')
    await expect(cards).toHaveCount(0)
    await page.getByLabel('付款状态').selectOption('')
    await page.getByLabel('订单来源').selectOption('')
    await page.getByLabel('搜索取餐').fill('#001')
    await expect(cards).toContainText('0138')
    await page.getByLabel('搜索取餐').fill('小林')
    await expect(cards).toHaveCount(2)
    await page.getByLabel('搜索取餐').fill('0166')
    await expect(page.locator('.pickup-card')).toHaveCount(1)
    await click('标记备好')
    await click('确认备好')
    await expect(button(page, '确认交付')).toBeDisabled()
    await page.getByLabel('备餐状态').selectOption('waiting')
    await expect(cards).toHaveCount(0)
    await page.getByLabel('备餐状态').selectOption('')
    await click('到店收款')
    await page.getByLabel('收到现金').fill('1')
    await expect(button(page, '确认收款')).toBeDisabled()
    await page.getByLabel('收到现金').fill('20')
    await page.route(
      '**/api/commands',
      async (route) => {
        expect((await route.fetch()).ok()).toBe(true)
        await route.abort()
      },
      { times: 1 },
    )
    await click('确认收款')
    await expect(page.getByText(/结果待查/).first()).toBeVisible()
    await page.reload()
    await click('用原命令重试')
    await expect(page.getByText(/现金结账已确认.*4.05/)).toBeVisible()
    await click('取餐')
    await page.getByLabel('搜索取餐').fill('0166')
    await expect(button(page, '到店收款')).toHaveCount(0)
    await click('确认交付')
    await shot('handover')
    await button(page, '确认已取餐').dblclick()
    await expect(page.locator('.pickup-card')).toHaveCount(0)
    expect(commands.join(' ')).not.toContain('21255501')
    await click('营业')
    await click('日结')
    await expect(page.getByRole('dialog')).toContainText('已付未取')
    await click('确认日结')
    await expect(page.getByText(/已日结/)).toBeVisible()
    const next = await context.newPage()
    await next.goto(pos.url)
    await button(next, '取餐').click()
    await button(next, '标记备好').click()
    await button(next, '确认备好').click()
    await button(next, '确认交付').click()
    await next.route(
      '**/api/commands',
      async (route) => {
        expect((await route.fetch()).ok()).toBe(true)
        await route.abort()
      },
      { times: 1 },
    )
    await button(next, '确认已取餐').click()
    await expect(next.getByText(/结果待查/).first()).toBeVisible()
    await next.reload()
    await button(next, '用原命令重试').click()
    await expect(next.getByText(/取餐处理已确认/)).toBeVisible()
    await button(next, '订单').click()
    await next.getByLabel('订单范围').selectOption('done')
    await next
      .locator('summary')
      .filter({ hasText: /自取.*001/ })
      .click()
    await expect(next.locator('details[open]').getByText(/已取餐.*Demo Lin.*POS-/)).toBeVisible()
    const history = next.locator('details[open]')
    await expect(history).not.toContainText('2125550138')
    await history.getByRole('button', { name: '联系顾客' }).click()
    await next.getByLabel('演示经理批准').check()
    await button(next, '查看完整号码').click()
    await expect(next.getByRole('dialog')).toContainText('2125550138')
    await button(next, '关闭').click()
    await next.close()
    const s: State = await (await page.request.get(pos.url + '/api/state')).json()
    expect(s.orders.filter((o) => o.collection?.collected)).toHaveLength(2)
    expect(s.days[0]?.report?.net).toBe(3090)
    expect(s.tasks).toHaveLength(2)
    expect(JSON.stringify(s)).not.toContain('21255501')
    expect(s.audit.filter((a) => a.kind === 'contact' && a.detail.includes('请求复制'))).toHaveLength(1)
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
