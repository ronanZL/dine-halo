import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import type { WorkBoard } from '../../packages/contracts/src/kitchen.ts'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
import { previousMerchant } from '../testing/legacy.ts'
const core: typeof Core = await import(compiled)
const createServer = previousMerchant(core.createServer)
test.use({ hasTouch: true, trace: 'off', screenshot: 'off' })

test('M6 E01 E02 E03 E07 · paid walk-in, independent portions, recall, cashier handoff', async ({
  page,
  browser,
}, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const app = await createServer({
    dbPath: join(mkdtempSync(join(root, 'm65-')), 'store.sqlite'),
    store: true,
    webRoot: join(process.cwd(), 'apps/pos/dist'),
  })
  const target = await app.listen({ host: '127.0.0.1', port: 0 })
  const main = await browser.newContext()
  try {
    let token = ''
    const post = async (path: string, data: object) => {
      const res = await main.request.post(target + '/api/' + path, {
        headers: {
          'x-store-version': '1',
          'x-command-id': randomUUID(),
          ...(token ? { authorization: 'Bearer ' + token } : {}),
        },
        data,
      })
      expect(res.ok(), await res.text()).toBe(true)
      return res.json()
    }
    const identity = (action: string, data: object = {}) => post('identity', { v: 1, action, ...data })
    const command = async (kind: string, fields: object = {}) =>
      (await post('commands', { kind, commandId: randomUUID(), ...fields })).result
    const board = (): Promise<WorkBoard> => post('kitchen', { action: 'board' })
    async function work(step: 'complete' | 'recall', code: string) {
      const row = (await board()).items.find((item) => item.body.code === code)!
      await post('kitchen', {
        action: 'work',
        workId: row.id,
        version: row.version,
        commandId: randomUUID(),
        step,
      })
    }
    await identity('setup', { name: '周店主', newPin: '0358', confirm: '0358' })
    token = (await identity('login', { pin: '0358' })).token
    for (const [role, pin] of [
      ['expo', '3681'],
      ['cashier', '4608'],
    ]) {
      await identity('create', {
        name: role,
        role,
        adminPin: '0358',
        newPin: pin,
        confirm: pin,
        temporary: false,
        reason: '轮岗',
      })
    }
    const dayId = (await command('openDay')).entityId
    const first = await command('quick', { dayId, mode: 'toGo', code: 'D12', choices: [], revision: 1 })
    const ref = { dayId, orderId: first.entityId }
    const tea = await command('add', { ...ref, version: 1, code: 'T01', choices: [], revision: 1 })
    const bill = await command('send', {
      ...ref,
      version: 2,
      portionIds: [first.portionId, tea.portionId],
    })
    await command('cash', { ...ref, version: 3, checkId: bill.checkId, tendered: 2000 })
    await work('complete', 'D12')
    const { pairCode } = await identity('issuePair', { name: '出餐终端' })
    const pairing = await page.request.post(target + '/api/identity', {
      headers: { 'x-command-id': randomUUID() },
      data: { v: 1, action: 'pair', code: pairCode },
    })
    expect(pairing.ok()).toBe(true)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    async function login(pin: string) {
      await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
      await page.keyboard.type(pin)
    }
    await page.goto(target)
    await login('3681')
    await button('出餐核对').tap()
    const mainDish = page.locator('.pack-line').filter({ hasText: 'D12' })
    const teaDish = page.locator('.pack-line').filter({ hasText: 'T01' })
    const check = (code: 'D12' | 'T01') =>
      (code === 'D12' ? mainDish : teaDish).getByRole('button', { name: '确认核对' })
    await expect(check('T01')).toBeDisabled()
    await expect(button('确认交付')).toHaveCount(0)
    await check('D12').click()
    await expect(button('撤销核对')).toHaveCount(1)
    await work('complete', 'T01')
    await check('T01').click()
    await expect(button('撤销核对')).toHaveCount(2)
    await work('recall', 'T01')
    await expect(button('撤销核对')).toHaveCount(1)
    await expect(check('T01')).toBeDisabled()
    await page.screenshot({ path: info.outputPath('m65-pack.png') })
    await work('complete', 'T01')
    await check('T01').click()
    await expect(button('撤销核对')).toHaveCount(2)
    await button('锁屏').click()
    await login('4608')
    await button('员工与设备').click()
    await button('出餐核对').click()
    await expect(page.locator('.pack-line')).toHaveCount(2)
    await expect(button('撤销核对')).toHaveCount(0)
    await button('返回收银').click()
    await button('取餐').click()
    await expect(page.locator('.pickup-card')).toContainText('现场打包')
    await button('标记备好').click()
    await button('确认备好').click()
    await button('确认交付').click()
    await button('确认已取餐').click()
    await expect(page.locator('.pickup-card')).toHaveCount(0)
    await expect.poll(async () => (await board()).items.length).toBe(0)
  } finally {
    await page.close()
    await main.close()
    await app.close()
  }
})
