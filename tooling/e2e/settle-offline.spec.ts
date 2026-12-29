import { expect } from '@playwright/test'
import { test, button, openTable } from './service-fixture.ts'

test.use({ hasTouch: true })
test('M4.6 F04 · recover a disconnected payment and refresh a second terminal without events', async ({
  page,
  context,
  store,
}) => {
  await openTable(page, /A03/)
  for (const name of [/T01/, /A01/, '提交厨房', '确认提交', '分账', '按份分账', '确认分账', '按账收款'])
    await button(page, name).click()
  const second = await context.newPage()
  try {
    await second.routeWebSocket('**/api/events', () => {})
    await second.goto(store.url)
    await button(second, /A03/).click()
    await button(second, '按账收款').click()
    const first = { name: '账单 1', exact: true }
    await second.getByRole('checkbox', first).check()
    await button(second, '正好').click()
    await expect(button(second, '确认收款')).toBeEnabled()
    await page.getByRole('checkbox', first).check()
    await button(page, '正好').click()
    const submitted: string[] = []
    page.on('request', (req) => {
      if (req.url().endsWith('/api/commands') && req.postDataJSON().kind === 'payBills')
        submitted.push(req.postData()!)
    })
    await page.route(
      '**/api/commands',
      async (route) => {
        expect((await route.fetch()).ok()).toBe(true)
        await page.route('**/api/state', (r) => r.abort())
        await route.abort()
      },
      { times: 1 },
    )
    await button(page, '确认收款').click()
    await expect(page.getByText(/失联/).first()).toBeVisible()
    await expect(button(page, '确认收款')).toBeDisabled()
    await expect(second.getByRole('dialog')).toContainText('剩余未付 $4.95', { timeout: 12000 })
    await expect(button(second, '确认收款')).toBeDisabled()
    await page.unroute('**/api/state')
    await page.reload()
    await button(page, '用原命令重试').first().click()
    await expect(button(page, '用原命令重试')).toHaveCount(0)
    expect(submitted).toHaveLength(2)
    expect(submitted[1]).toBe(submitted[0])
    expect((await store.read()).settlements).toMatchObject([{ paid: 250 }])
  } finally {
    await second.close()
  }
})
