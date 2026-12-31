import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test.use({ hasTouch: true, trace: 'off', screenshot: 'off' })

test('M6 K01 K03 K06 · grouped portions, lost reply, recall, polling and print console', async ({
  page,
}, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const app = await createServer({
    dbPath: join(mkdtempSync(join(root, 'm63-')), 'store.sqlite'),
    store: true,
  })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  try {
    let token = ''
    const post = async (path: string, data: object) => {
      const response = await page.request.post(pos.url + '/api/' + path, {
        data,
        headers: {
          'x-command-id': randomUUID(),
          'x-store-version': '1',
          ...(token ? { authorization: 'Bearer ' + token } : {}),
        },
      })
      expect(response.ok(), await response.text()).toBe(true)
      return response.json()
    }
    const identity = (action: string, data: object = {}) => post('identity', { v: 1, action, ...data })
    await identity('setup', { name: '周店主', newPin: '0358', confirm: '0358' })
    token = (await identity('login', { pin: '0358' })).token
    await identity('create', {
      name: '蒋师傅',
      role: 'kitchen',
      stations: ['热档'],
      adminPin: '0358',
      newPin: '3816',
      confirm: '3816',
      temporary: false,
      reason: '试用',
    })
    const command = async (kind: string, data: object = {}) =>
      (await post('commands', { commandId: randomUUID(), kind, ...data })).result
    const dayId = (await command('openDay')).entityId
    const orderId = (await command('seat', { dayId, tableId: 'A03', guests: 2 })).entityId
    const ref = { dayId, orderId }
    const portionIds = []
    for (const version of [1, 2])
      portionIds.push(
        (await command('add', { ...ref, version, code: 'D12', revision: 1, choices: [] })).portionId,
      )
    await command('send', { ...ref, version: 3, portionIds })
    await identity('logout')
    await page.goto(pos.url + '/?store=1')
    const login = async (pin: string) => {
      await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
      await page.keyboard.type(pin)
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await login('3816')
    await button('进入厨显').tap()
    await button('同菜汇总').click()
    await expect(button('开始制作')).toHaveCount(2)
    await expect(page.getByText('× 2', { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath('m63-board.png') })
    const ids: string[] = []
    let offline = false
    await page.route('**/api/kitchen', async (route) => {
      const input = route.request().postDataJSON()
      if (offline) return route.abort()
      if (!input.commandId) return route.continue()
      ids.push(input.commandId)
      if (ids.length > 1) return route.continue()
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort()
    })
    await button('开始制作').first().tap()
    await button('核实原操作').click()
    await expect(button('开始制作')).toHaveCount(1)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
    await button('完成制作').first().click()
    await expect(button('召回')).toBeVisible()
    offline = true
    await expect(button('召回')).toBeDisabled({ timeout: 8000 })
    offline = false
    await expect(button('召回')).toBeEnabled({ timeout: 8000 })
    await button('召回').click()
    await expect(button('召回')).toHaveCount(0)
    await button('锁屏').click()
    // Keep the actual two portions, simulate their alert ages without waiting 15 minutes.
    await page.route('**/api/state', async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          kitchenAlerts: { warning: 1, overdue: 1, notices: 0, printing: 0 },
        },
      })
    })
    await page.route('**/api/kitchen', async (route) => {
      if (route.request().postDataJSON().action !== 'board') return route.fallback()
      const response = await route.fetch()
      const board = await response.json()
      board.items[0].alert = 'overdue'
      board.items[1].alert = 'warning'
      await route.fulfill({ response, json: board })
    })
    await login('0358')
    await page.getByRole('button', { name: /A03/ }).first().click()
    await expect(button('桌台')).toBeVisible()
    for (const [label, alert] of [
      ['超时 1', 'overdue'],
      ['预警 1', 'warning'],
    ] as const) {
      await button(label).click()
      await expect(page.locator('.kb-portion')).toHaveCount(1)
      await expect(page.locator('.kb-portion')).toHaveAttribute('data-alert', alert)
      await button('返回收银').click()
      await expect(button('桌台')).toBeVisible()
      await expect(page.getByText(/A03 · 堂食/).first()).toBeVisible()
    }
    await button('员工与设备').click()
    await button('打印任务').click()
    await expect(page.getByRole('heading', { name: '打印任务', level: 1 })).toBeVisible()
  } finally {
    await page.close()
    await pos.close()
    await app.close()
  }
})
