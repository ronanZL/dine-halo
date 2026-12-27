import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'
const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test('A03 · two portions, kitchen, cash, closing and restart', async ({ page }, info) => {
  const dir = join(process.cwd(), '.local', 'test')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(mkdtempSync(join(dir, 'edge-')), 'store.sqlite')
  let app = await createServer({ dbPath })
  const host = '127.0.0.1'
  const target = await app.listen({ host, port: 0 })
  const pos = await serve(target)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  const click = async (name: string | RegExp) => button(name).click()
  async function shot(name: string) {
    await page.screenshot({ path: info.outputPath(name + '.png') })
    const overflow = await page.evaluate(() =>
      Array.from(document.querySelectorAll('main,nav,aside,.workspace,.modal,.dish,.choice,.table-tile'))
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => el.className),
    )
    expect(overflow).toEqual([])
  }
  try {
    await page.goto(pos.url)
    await expect(button('开启营业日')).toBeEnabled()
    await shot('start')
    await click('开启营业日')
    await click(/A03/)
    await click('确认开桌')
    await click(/C12/)
    await expect(button('请选择汤品')).toBeDisabled()
    await click(/蛋花汤/)
    await expect(button(/白饭/)).toHaveAttribute('aria-pressed', 'true')
    await click(/加入订单.*12.95/)
    await click(/C12/)
    await click(/酸辣汤/)
    await click(/炒饭/)
    await shot('options')
    await click(/加入订单.*14.45/)
    await expect(page.getByText('$27.40', { exact: true })).toBeVisible()
    await shot('order')
    await click('提交厨房')
    await click('确认提交')
    await click('查看厨房任务')
    await expect(page.getByText('待处理', { exact: true })).toHaveCount(2)
    await click('堂食')
    await click(/A03/)
    await click('现金结账')
    await click('$30')
    await expect(page.getByText('$2.60', { exact: true })).toBeVisible()
    await shot('cash')
    if (info.project.name === '1280') {
      // Let the authoritative backend commit, then lose only its reply.
      await page.route(
        '**/api/commands',
        async (route) => {
          const result = await route.fetch()
          expect(result.ok()).toBe(true)
          await route.abort('failed')
        },
        { times: 1 },
      )
      await click('确认收款')
      await expect(page.getByText(/现金结账结果待查/).first()).toBeVisible()
      await page.reload()
      await click('用原命令重试')
    } else await click('确认收款')
    await expect(page.getByRole('status')).toContainText('找零 $2.60')
    await expect(button(/A03/)).toContainText('空闲')
    await click('订单')
    await page.locator('summary').first().click()
    await expect(page.getByText(/净收 \$27.40/)).toBeVisible()
    await click('审计')
    await expect(page.locator('details')).toHaveCount(6)
    await click('营业')
    await click('日结')
    await click('确认日结')
    await expect(page.getByText(/已日结/)).toBeVisible()
    await shot('report')
    await app.close()
    await page.reload()
    await expect(page.getByRole('alert')).toContainText('门店主机失联')
    app = await createServer({ dbPath })
    await app.listen({ host, port: Number(new URL(target).port) })
    await click('重新连接')
    await click('营业')
    await expect(page.getByText('$27.40', { exact: true })).toHaveCount(3)
    await click('订单')
    await expect(page.locator('summary')).toContainText('已结清')
    await click('审计')
    await expect(page.locator('details')).toHaveCount(7)
    await click('厨房')
    await expect(page.getByText('待处理', { exact: true })).toHaveCount(2)
    if (info.project.name === '1366') {
      await click('堂食')
      await click('开启营业日')
      await click(/A03/)
      await click('确认开桌')
      await click('撤销空桌')
      await expect(button(/A03/)).toContainText('空闲')
      await click('订单')
      await expect(page.locator('summary').first()).toContainText('已撤销')
    }
    expect(errors).toEqual([])
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
