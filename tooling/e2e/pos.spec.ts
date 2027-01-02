import { confirmTable, enableAutoClear } from './dining.ts'
import { DatabaseSync } from 'node:sqlite'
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
    await enableAutoClear(page, pos.url)
    await page.goto(pos.url)
    await expect(button('开启营业日')).toBeEnabled()
    await expect(button(/暂不可开桌/)).toHaveCount(8)
    await shot('start')
    await click(/A03/)
    const prompt = page.getByRole('dialog', { name: 'A03 · 营业日尚未开启' })
    await expect(prompt).toContainText('开启后，请再选择桌台开桌')
    await shot('locked')
    await click('取消')
    await expect(button(/A03/)).toContainText('暂不可开桌')
    await button(/A03/).press('Enter')
    await prompt.getByRole('button', { name: '开启营业日' }).click()
    await expect(button(/A03/)).toContainText('空闲')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await click(/A03/)
    await confirmTable(page, 2)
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
    await expect(
      page.locator('.kitchen-progress-lines').getByText('待制作', { exact: true }),
    ).toHaveCount(2)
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
    await page.getByLabel('订单范围').selectOption('all')
    await page.locator('summary').first().click()
    await expect(page.getByText(/净收 \$27.40/)).toBeVisible()
    await click('审计')
    await expect(page.locator('details')).toHaveCount(8)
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
    await page.getByLabel('订单范围').selectOption('all')
    await expect(page.locator('summary')).toContainText('已付款')
    await click('审计')
    await expect(page.locator('details')).toHaveCount(9)
    await click('厨房')
    await expect(
      page.locator('.kitchen-progress-lines').getByText('待制作', { exact: true }),
    ).toHaveCount(2)
    if (info.project.name === '1366') {
      await click('堂食')
      await expect(button(/暂不可开桌/)).toHaveCount(8)
      await click('开启营业日')
      await click(/A03/)
      await confirmTable(page, 2)
      await click('撤销空桌')
      await expect(button(/A03/)).toContainText('空闲')
      await click('订单')
      await page.getByLabel('订单范围').selectOption('all')
      await expect(page.locator('summary').filter({ hasText: '已撤销' }).first()).toContainText('已撤销')
    }
    expect(errors).toEqual([])
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})

test.describe('未送菜品', () => {
  test.use({ hasTouch: true })
  test('A03 · seat, preview, edit, conflict and cancel before sending', async ({
    page,
    context,
  }, info) => {
    const dir = join(process.cwd(), '.local', 'test')
    mkdirSync(dir, { recursive: true })
    const dbPath = join(mkdtempSync(join(dir, 'draft-')), 'store.sqlite')
    const app = await createServer({ dbPath })
    const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' })
    const click = async (name: string | RegExp) => button(name).click()
    const total = page.locator('aside h1')
    const modal = page.getByRole('dialog')
    const shot = async (name: string) => {
      await page.screenshot({ path: info.outputPath(name + '.png') })
      expect(
        await page.evaluate(() =>
          Array.from(
            document.querySelectorAll('main,aside,.workspace,.modal,.seats,.line,.dish,.choice'),
          )
            .filter((e) => e.scrollWidth > e.clientWidth + 2)
            .map((e) => e.className),
        ),
      ).toEqual([])
    }
    try {
      await page.goto(pos.url)
      await click('开启营业日')
      await click(/A03/)
      await confirmTable(page, 2)
      await expect(button('全桌共享')).toHaveAttribute('aria-pressed', 'true')
      await button('1 号座').tap()
      await click(/C12/)
      await click(/蛋花汤/)
      await click(/加入订单.*12.95/)
      await click('2 号座')
      await click(/C12/)
      await click(/酸辣汤/)
      await click(/炒饭/)
      await click(/加入订单.*14.45/)
      await expect(total).toHaveText('$27.40')
      await expect(button('2 号座')).toHaveAttribute('aria-pressed', 'true')
      await shot('seats')
      await button('编辑第 2 份').press('Enter')
      await click(/白饭/)
      await expect(modal).toContainText('减少 $1.50')
      await shot('edit')
      await click('保存修改')
      await expect(total).toHaveText('$25.90')
      await click('编辑第 2 份')
      await click(/炒饭/)
      await click('保存修改')
      await expect(total).toHaveText('$27.40')
      if (info.project.name === '1280') {
        const peer = await context.newPage()
        await peer.goto(pos.url)
        await peer.getByRole('button', { name: /A03/ }).click()
        await peer.getByRole('button', { name: '编辑第 2 份' }).click()
        await peer.getByRole('button', { name: /白饭/ }).click()
        await click('编辑第 2 份')
        await modal.getByRole('button', { name: '全桌共享' }).click()
        await click('保存修改')
        await expect(peer.getByRole('dialog')).toContainText('订单已更新')
        await expect(peer.getByRole('button', { name: '保存修改' })).toBeDisabled()
        await peer.close()
      }
      await click(/T01/)
      await expect(button('编辑第 3 份')).toContainText('2 号座')
      await click('编辑第 3 份')
      await click('撤销此份')
      if (info.project.name === '1366') {
        await page.route(
          '**/api/commands',
          async (route) => {
            const response = await route.fetch()
            expect(response.ok()).toBe(true)
            await route.abort('failed')
          },
          { times: 1 },
        )
        await click('确认撤销此份')
        await expect(modal).toContainText('撤销菜品结果待查')
        await page.reload()
        await click('用原命令重试')
        await expect(page.getByRole('status')).toContainText('撤销菜品已确认')
      } else await click('确认撤销此份')
      await expect(total).toHaveText('$27.40')
      await click('提交厨房')
      await expect(modal).not.toContainText('茉莉花茶')
      await click('确认提交')
      await click('查看厨房任务')
      await expect(page.locator('.kitchen-progress-card')).toHaveCount(1)
      await expect(page.locator('.kitchen-progress-lines p')).toHaveCount(2)
      await click('订单')
      await page.getByLabel('订单范围').selectOption('all')
      await page.locator('summary').first().click()
      await expect(page.locator('details')).toContainText('已撤销')
      if (info.project.name === '1024') {
        await click('堂食')
        await click(/A08/)
        await confirmTable(page, 8)
        await button('8 号座').tap()
        for (const n of [1, 2]) {
          await button(/T01/).tap()
          await button('编辑第 ' + n + ' 份').tap()
          await button('撤销此份').tap()
          await button('确认撤销此份').tap()
          await expect(button('提交厨房')).toBeDisabled()
          await expect(total).toHaveText('$0.00')
        }
        await click('撤销未送订单并关桌')
        await click('确认关桌')
        await expect(button(/A08/)).toContainText('空闲')
      }
    } finally {
      await page.close()
      await pos.close()
      await app.close()
    }
  })
})

test('M2.3 · partial sends, retry batch two and settle one bill', async ({ page }, info) => {
  const dir = join(process.cwd(), '.local', 'test')
  mkdirSync(dir, { recursive: true })
  // One isolated store per viewport.
  const dbPath = join(mkdtempSync(join(dir, 'batch-')), 'store.sqlite')
  let app = await createServer({ dbPath })
  const host = '127.0.0.1'
  const target = await app.listen({ host, port: 0 })
  const pos = await serve(target)
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  const click = async (name: string | RegExp) => button(name).click()
  const modal = page.getByRole('dialog')
  const shot = async (name: string) => {
    await page.screenshot({ path: info.outputPath(name + '.png') })
    expect(
      await page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            'main,aside,.workspace,.modal,.line,.dish,.batch-bar,.totals,.table-tile',
          ),
        )
          .filter((e) => e.scrollWidth > e.clientWidth + 2)
          .map((e) => e.className),
      ),
    ).toEqual([])
  }
  try {
    await enableAutoClear(page, pos.url)
    await page.goto(pos.url)
    await click('开启营业日')
    await click(/A03/)
    await confirmTable(page, 2)
    await click(/C12/)
    await click(/蛋花汤/)
    await click(/加入订单.*12.95/)
    await click(/C12/)
    await click(/酸辣汤/)
    await click(/炒饭/)
    await click(/加入订单.*14.45/)
    await click('提交厨房')
    await click('确认提交')
    await expect(button('现金结账')).toBeEnabled()
    await expect(button(/D12/)).toContainText('余 18')
    await click(/T01/)
    await expect(button('现金结账')).toBeDisabled()
    await expect(page.locator('aside')).toContainText('$29.90')
    await expect(page.locator('aside')).toContainText('$27.40')
    await shot('mixed')
    await click('桌台')
    await expect(button(/A03/)).toContainText('未送 1')
    await expect(button(/A03/)).toContainText('$27.40')
    await shot('mixed-floor')
    await click(/A03/)
    await page.getByRole('checkbox', { name: '送出第 3 份' }).uncheck()
    await expect(button('提交厨房')).toBeDisabled()
    await page.getByRole('checkbox', { name: '送出第 3 份' }).check()
    await click('提交厨房')
    await expect(modal).toContainText('茉莉花茶')
    await expect(modal).not.toContainText('左宗鸡')
    await shot('batch')
    if (info.project.name === '1280') {
      await page.route(
        '**/api/commands',
        async (route) => {
          expect((await route.fetch()).ok()).toBe(true)
          await route.abort('failed')
        },
        { times: 1 },
      )
      await click('确认提交')
      await expect(modal).toContainText('提交厨房结果待查')
      await app.close()
      app = await createServer({ dbPath })
      await app.listen({ host, port: Number(new URL(target).port) })
      await page.reload()
      await click('用原命令重试')
      await expect(page.getByRole('status')).toContainText('提交厨房已确认')
    } else await click('确认提交')
    await expect(button('现金结账')).toBeEnabled()
    await click('查看厨房任务')
    await expect(page.locator('.kitchen-progress-card')).toHaveCount(1)
    await expect(page.locator('.kitchen-progress-lines')).toContainText('第 2 批')
    await click('堂食')
    await click(/A03/)
    await click('现金结账')
    await click('$30')
    await expect(modal).toContainText('$0.10')
    await click('确认收款')
    await expect(button(/A03/)).toContainText('空闲')
    await click('营业')
    await click('日结')
    await click('确认日结')
    await expect(page.getByText('$29.90', { exact: true })).toHaveCount(3)
    if (info.project.name === '1024') {
      const db = new DatabaseSync(dbPath)
      try {
        db.exec("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
      } finally {
        db.close()
      }
      await click('堂食')
      await click('开启营业日')
      await click(/A03/)
      await confirmTable(page, 2)
      await click(/C12/)
      await click(/蛋花汤/)
      await click(/加入订单.*12.95/)
      await click(/D12/)
      await click(/T01/)
      await click('提交厨房')
      await click('确认提交')
      await expect(modal).toContainText('需要 2 份，余 1 份')
      await modal.getByRole('button', { name: '关闭' }).click()
      await page.getByRole('checkbox', { name: '送出第 2 份' }).uncheck()
      await click('提交厨房')
      await expect(modal).not.toContainText('左宗鸡单点')
      await click('确认提交')
      await expect(button(/D12/)).toBeDisabled()
      await expect(button(/C12/)).toBeDisabled()
      await expect(button('现金结账')).toBeDisabled()
      await expect(page.locator('aside')).toContainText('$15.45')
      await click('编辑第 2 份')
      await click('撤销此份')
      await click('确认撤销此份')
      await expect(button('现金结账')).toBeEnabled()
    }
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})

test.describe('已送菜品', () => {
  test.use({ hasTouch: true })
  test('M2.4–5 · approvals, adjustments, restock retry and cancellation', async ({ page }, info) => {
    const dir = join(process.cwd(), '.local', 'test')
    mkdirSync(dir, { recursive: true })
    const dbPath = join(mkdtempSync(join(dir, 'adjust-')), 'store.sqlite')
    const approvalMode =
      info.project.name === '1024' ? 'strict' : info.project.name === '1280' ? 'tiered' : 'relaxed'
    const app = await createServer({ dbPath, approvalMode })
    const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' })
    const click = async (name: string | RegExp) => button(name).click()
    const modal = page.getByRole('dialog')
    const approve = async () => modal.getByLabel('演示经理批准', { exact: true }).check()
    const reason = async (value: string) => modal.getByLabel('操作原因').fill(value)
    const shot = async (name: string) => {
      await page.screenshot({ path: info.outputPath(name + '.png') })
      expect(
        await page.evaluate(() =>
          Array.from(document.querySelectorAll('main,aside,.workspace,.modal,.line,details,summary'))
            .filter((e) => e.scrollWidth > e.clientWidth + 2)
            .map((e) => e.className),
        ),
      ).toEqual([])
    }
    try {
      await page.goto(pos.url)
      await click('开启营业日')
      await click(/A03/)
      await confirmTable(page, 2)
      await click(/C12/)
      await click(/酸辣汤/)
      await click(/加入订单.*12.95/)
      await click('提交厨房')
      await click('确认提交')
      await button('编辑第 1 份').tap()
      await modal.getByRole('button', { name: '2 号座' }).click()
      await click('保存修改')
      await expect(button('编辑第 1 份')).toContainText('2 号座')
      await button('编辑第 1 份').press('Enter')
      await click(/炒饭/)
      await click('核对改配')
      await expect(modal).toContainText('白饭 → 炒饭')
      await expect(button('确认改配')).toBeDisabled()
      await reason('客人加炒饭')
      if (approvalMode === 'strict') {
        await expect(button('确认改配')).toBeDisabled()
        await approve()
      }
      await shot('approve')
      await click('确认改配')
      await expect(page.locator('aside h1')).toHaveText('$14.45')
      await click('编辑第 1 份')
      await click('退菜')
      await reason('客人离店')
      if (approvalMode !== 'relaxed') await approve()
      await expect(button('确认退菜')).toBeEnabled()
      await modal.getByLabel('已确认未制作，申请返还 1 份').check()
      await expect(button('确认退菜')).toBeDisabled()
      await modal.getByLabel('返还原因').fill('已与厨房核实')
      await expect(button('确认退菜')).toBeDisabled()
      await modal.getByLabel('演示经理批准返还').check()
      await shot('return')
      if (info.project.name === '1280') {
        await page.route(
          '**/api/commands',
          async (route) => {
            expect((await route.fetch()).ok()).toBe(true)
            await route.abort('failed')
          },
          { times: 1 },
        )
        await click('确认退菜')
        await expect(modal).toContainText('撤销菜品结果待查')
        await page.reload()
        await click('用原命令重试')
        await expect(page.getByRole('status')).toContainText('撤销菜品已确认')
      } else await click('确认退菜')
      await expect(button(/D12/)).toContainText('余 20')
      await expect(button('现金结账')).toBeDisabled()
      await click('查看厨房任务')
      await expect(page.locator('.kitchen-progress-card')).toHaveCount(1)
      await expect(page.locator('.kitchen-progress-ticket')).toHaveCount(2)
      await expect(page.locator('.kitchen-progress-ticket').filter({ hasText: '撤销票' })).toContainText(
        '酸辣汤',
      )
      await expect(page.locator('.kitchen-progress-ticket').filter({ hasText: '改菜票' })).toBeVisible()
      await shot('tickets')
      await click('堂食')
      await expect(button(/本日厨房待处理/)).toContainText('3 项')
      await click(/A03/)
      await click('撤销已送订单并关桌')
      await reason('全部退菜')
      await expect(button('确认关桌')).toBeDisabled()
      await approve()
      await click('确认关桌')
      await expect(button(/A03/)).toContainText('空闲')
      await click('订单')
      await page.getByLabel('订单范围').selectOption('all')
      await page.locator('summary').filter({ hasText: '已撤销' }).first().click()
      await expect(page.locator('details')).toContainText('账单已撤销')
      await expect(page.locator('details')).toContainText('已与厨房核实')
      await shot('history')
    } finally {
      await page.close()
      await pos.close()
      await app.close()
    }
  })
})
