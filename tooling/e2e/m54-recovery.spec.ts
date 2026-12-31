import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test as base, expect, type Browser, type Page } from '@playwright/test'
import type * as Core from '../../apps/store-core/src/server.ts'
import { confirmTable } from './dining.ts'
const compiled = '../../apps/store-core/dist/server.js'
import { previousMerchant } from '../testing/legacy.ts'
const core: typeof Core = await import(compiled)
const createServer = previousMerchant(core.createServer)

type Host = { url: string; stop: () => Promise<void>; restart: () => Promise<void> }
const test = base.extend<{ host: Host; station: string }>({
  host: async ({ browserName }, use) => {
    const root = join(process.cwd(), '.local', 'test')
    mkdirSync(root, { recursive: true })
    const dir = mkdtempSync(join(root, browserName + '-store-lock-'))
    const config = {
      dbPath: join(dir, 'store.sqlite'),
      store: true,
      webRoot: join(process.cwd(), 'apps/pos/dist'),
    }
    let accounts = await createServer(config)
    const target = await accounts.listen({ host: '127.0.0.1', port: 0 })
    try {
      await use({
        url: target,
        stop: async () => {
          await accounts.close()
        },
        restart: async () => {
          accounts = await createServer(config)
          await accounts.listen({ host: '127.0.0.1', port: Number(new URL(target).port) })
        },
      })
    } finally {
      await accounts.close()
    }
  },
  station: async ({ page, host }, use) => {
    try {
      const identity = async (body: object, token = '') => {
        const response = await page.request.post(host.url + '/api/identity', {
          headers: {
            'X-Command-Id': randomUUID(),
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
          },
          data: { v: 1, ...body },
        })
        const result = await response.json()
        expect(result.ok).toBe(true)
        return result
      }
      await identity({ action: 'setup', name: '周店主', newPin: '0358', confirm: '0358' })
      const admin = await identity({ action: 'login', pin: '0358' })
      for (const [name, role, pin] of [
        ['吴小松', 'server', '3850'],
        ['陈小林', 'cashier', '3851'],
      ]) {
        await identity(
          {
            action: 'create',
            name,
            role,
            newPin: pin,
            confirm: pin,
            adminPin: '0358',
            temporary: false,
            reason: '测试',
          },
          admin.token,
        )
      }
      await identity({ action: 'logout' }, admin.token)
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.name))
      const url = host.url + '/?store=1'
      await page.goto(url)
      await use(url)
      expect(errors).toEqual([])
    } finally {
      await page.close()
    }
  },
})
test.use({ trace: 'off', screenshot: 'off', hasTouch: true })
function terminal(page: Page) {
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  const pad = page.getByRole('group', { name: '请输入员工 PIN' })
  async function login(value: string) {
    await expect(pad).toBeVisible()
    await page.keyboard.type(value)
    await expect(button('员工与设备')).toBeVisible()
  }
  return { button, pad, login }
}

async function paired(browser: Browser, page: Page, station: string) {
  const context = await browser.newContext()
  const second = await context.newPage()
  try {
    async function post(client: Page, data: object, token = '') {
      const response = await client.request.post(new URL('/api/identity', station).toString(), {
        headers: {
          'X-Command-Id': randomUUID(),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        data: { v: 1, ...data },
      })
      const result = await response.json()
      expect(result.ok).toBe(true)
      return result
    }
    const admin = await post(page, { action: 'login', pin: '0358' })
    const issued = await post(page, { action: 'issuePair', name: '分台' }, admin.token)
    await post(second, { action: 'pair', code: issued.pairCode })
    await post(page, { action: 'logout' }, admin.token)
    return second
  } catch (error) {
    await context.close()
    throw error
  }
}
for (const push of [true, false]) {
  test(
    'M5 I06 · replacement locks old terminal via ' +
      (push ? 'WebSocket without polling' : 'HTTP without WebSocket'),
    async ({ page, station, browser }) => {
      const second = await paired(browser, page, station)
      try {
        const first = terminal(page)
        await second.goto(station)
        if (!push) await page.routeWebSocket('**/api/events*', (socket) => socket.close())
        const ready = push
          ? page
              .waitForEvent('websocket')
              .then((ws) =>
                ws.waitForEvent('framereceived', { predicate: (f) => f.payload === 'refresh' }),
              )
          : undefined
        await first.login('0358')
        await ready
        if (push) {
          await first.button('员工与设备').click()
          await expect(first.button('设备管理')).toBeVisible()
          await page.route('**/api/identity', (route) => route.abort())
          await page.route('**/api/state', (route) => route.abort())
        }
        await terminal(second).login('0358')
        await expect(first.pad).toBeVisible({ timeout: push ? 2000 : 10000 })
        if (push) await expect(page.getByRole('alert')).toContainText('账号已在另一台设备登录')
        await expect(terminal(second).button('员工与设备')).toBeVisible()
      } finally {
        await second.context().close()
      }
    },
  )
}
async function order(page: Page) {
  const { button, login } = terminal(page)
  await login('0358')
  await button('开启营业日').click()
  await expect(button(/A03/)).toContainText('空闲')
  await button(/A03/).click()
  await confirmTable(page, 2)
  await button(/C12/).click()
  await button(/蛋花汤/).click()
  await button(/加入订单.*12.95/).click()
  await button('提交厨房').click()
  await button('确认提交').click()
  await expect(button('查看厨房任务')).toBeVisible()
}
async function lose(page: Page, kind: string, committed: boolean) {
  const attempts: string[] = []
  await page.route('**/api/commands', async (route) => {
    const c = route.request().postDataJSON()
    if (c.kind !== kind) return route.continue()
    attempts.push(c.commandId)
    if (attempts.length > 1) return route.continue()
    if (committed) {
      const response = await route.fetch()
      expect((await response.json()).ok).toBe(true)
    }
    return route.abort('failed')
  })
  return attempts
}
for (const committed of [true, false]) {
  test(
    'M5 ' +
      (committed
        ? 'D05 committed receipt survives reload'
        : 'D07 absence requires manual same-ID retry and fresh approval'),
    async ({ page, station }) => {
      await expect(page).toHaveURL(station)
      await order(page)
      const { button, login } = terminal(page)
      const attempts = await lose(page, 'discount', committed)
      async function verify() {
        await expect(page.getByRole('group', { name: '请输入经理 PIN' })).toBeVisible()
        await page.keyboard.type('0358')
        await button('验证身份').click()
        await button('批准并执行').click()
      }
      await button('优惠').click()
      await page.getByLabel('优惠值').fill('100')
      await page.getByLabel('操作原因').fill('测试折扣')
      await button('确认优惠').click()
      await verify()
      await expect(button('核对原结果')).toBeEnabled()
      await page.reload()
      await login('0358')
      await page.route('**/api/receipt', (route) => route.abort(), { times: 1 })
      await button('核对原结果').click()
      await expect(page.getByText(/仍未核实/)).toBeVisible()
      await expect(button('用原命令重试')).toHaveCount(0)
      await button('核对原结果').click()
      if (!committed) {
        await expect(page.getByText(/未提交/)).toBeVisible()
        expect(attempts).toHaveLength(1)
        await button('用原命令重试').click()
        await verify()
      }
      await expect(page.getByRole('status')).toContainText('优惠已确认')
      expect(attempts).toHaveLength(committed ? 1 : 2)
      expect(new Set(attempts).size).toBe(1)
    },
  )
}
test('M6 D06 · one pending payment across two tables is reviewed once', async ({
  page,
  station,
}, info) => {
  const api = (path: string) => new URL('/api/' + path, station).toString()
  const ownerToken = async () => {
    const session = await page.request.post(api('identity'), {
      headers: { 'x-command-id': randomUUID() },
      data: { v: 1, action: 'login', pin: '0358' },
    })
    return 'Bearer ' + (await session.json()).token
  }
  const headers = { authorization: await ownerToken(), 'x-store-version': '1' }
  async function command(kind: string, fields: object = {}) {
    const response = await page.request.post(api('commands'), {
      headers: { ...headers, 'x-command-id': randomUUID() },
      data: { commandId: randomUUID(), kind, ...fields },
    })
    const result = await response.json()
    expect(result.ok, kind + ' ' + result.error?.code).toBe(true)
    return result.result
  }
  const dayId = (await command('openDay')).entityId
  const targets = []
  const bills = []
  for (const tableId of ['A03', 'A04']) {
    const orderId = (await command('seat', { dayId, tableId, guests: 1 })).entityId
    const { portionId } = await command('add', {
      dayId,
      orderId,
      version: 1,
      code: 'T01',
      choices: [],
      revision: 1,
    })
    await command('send', { dayId, orderId, version: 2, portionIds: [portionId] })
    targets.push({ orderId, version: 3 })
    bills.push({ portionIds: [portionId] })
  }
  await command('saveSplit', { dayId, targets, confirm: true, bills })
  const state = async () => (await page.request.get(api('state'), { headers })).json()
  const [plan] = (await state()).splits
  const { paymentId } = await command('payBills', {
    dayId,
    planId: plan.id,
    quote: plan.quote,
    billIds: plan.bills.map((b: { id: string }) => b.id),
    tendered: 500,
  })
  const { login, button } = terminal(page)
  await login('3851')
  await button('异常交易核对').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('listitem')).toHaveCount(1)
  for (const text of ['A03', 'A04', '$5.00', '周店主']) await expect(dialog).toContainText(text)
  await button('核实回执').click()
  await expect(dialog.getByRole('status')).toContainText(paymentId)
  await page.screenshot({ path: info.outputPath('receipt-split.png') })
  // Switching employees on this device invalidates the original owner's session.
  headers.authorization = await ownerToken()
  const after = await state()
  expect(after.settlements).toHaveLength(1)
  expect(after.closing.pending).toHaveLength(1)
})
test('M6 receipt lookup · empty list and read-only advanced lookup', async ({ page, station }, info) => {
  await expect(page).toHaveURL(station)
  const { button, login } = terminal(page)
  await login('3851')
  await button('异常交易核对').click()
  await expect(page.getByText('当前没有待核实交易')).toBeVisible()
  await expect(page.getByLabel('命令号')).not.toBeVisible()
  await page.screenshot({ path: info.outputPath('receipt-empty.png') })
  await button('高级查询').click()
  await page.getByLabel('命令号').fill('fake-missing')
  await page.keyboard.press('Enter')
  await expect(page.getByText('未提交', { exact: true })).toBeVisible()
  await button('高级查询').click()
  await expect(page.getByText('未提交', { exact: true })).not.toBeVisible()
})
test('M5 D06 L02 · cash lock clears input, another cashier can only inspect original receipt', async ({
  page,
  station,
}, info) => {
  await expect(page).toHaveURL(station)
  await order(page)
  const { button, login } = terminal(page)
  const attempts = await lose(page, 'cash', true)
  await button('现金结账').click()
  await page.getByLabel('收到现金', { exact: true }).fill('20')
  await page.keyboard.press('F12')
  await login('0358')
  await button('现金结账').click()
  await expect(page.getByLabel('收到现金', { exact: true })).toHaveValue('')
  await button('正好').click()
  await button('确认收款').click()
  await expect(button('核对原结果')).toBeEnabled()
  await page.keyboard.press('F12')
  await login('3851')
  await expect(button('用原命令重试')).toHaveCount(0)
  await expect(button('核对原结果')).toHaveCount(0)
  await button('异常交易核对').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('A03')
  await expect(dialog).toContainText('$12.95')
  await expect(dialog).toContainText('周店主')
  await expect(dialog.locator('time')).toHaveText(/\d+:\d+/)
  await expect(dialog).not.toContainText(attempts[0]!)
  await page.screenshot({ path: info.outputPath('receipt-pending.png') })
  await button('核实回执').click()
  await expect(page.getByText(/已提交/)).toBeVisible()
  await page.keyboard.press('F12')
  await login('0358')
  await button('核对原结果').click()
  await expect(page.getByRole('status')).toContainText('现金结账已确认')
  expect(attempts).toHaveLength(1)
})
test('M5 L03 · HTTP keeps working without WS, LAN failure pauses writes until reauthentication', async ({
  page,
  browser,
  station,
}) => {
  const second = await paired(browser, page, station)
  try {
    const { login, button, pad } = terminal(page)
    await expect(page).toHaveURL(station)
    await page.routeWebSocket('**/api/events*', (socket) => socket.close())
    await login('0358')
    await button('开启营业日').click()
    await expect(button(/A03/)).toContainText('空闲')
    await second.goto(station)
    const other = terminal(second)
    await other.login('3851')
    await other.button(/A03/).click()
    await confirmTable(second, 2)
    await expect(other.button(/C12/)).toBeVisible()
    await expect(button(/A03/)).not.toContainText('空闲', { timeout: 12000 })
    await page.context().setOffline(true)
    await expect(page.getByText(/暂停交易/)).toBeVisible({ timeout: 12000 })
    await expect(button(/A03/)).toBeDisabled()
    await other.button('保存并退出').click()
    await other.login('3851')
    await other.button(/A05/).click()
    await confirmTable(second, 2)
    await expect(other.button(/C12/)).toBeVisible()
    await page.context().setOffline(false)
    await expect(pad).toBeVisible({ timeout: 12000 })
    await login('0358')
    await expect(button(/A05/)).not.toContainText('空闲')
  } finally {
    await second.context().close()
  }
})

test('M5 L05 · stopping the host pauses both terminals and a restart preserves the open order', async ({
  host,
  station,
  page,
  browser,
}, info) => {
  const second = await paired(browser, page, station)
  const clients = [page, second]
  try {
    await second.goto(station)
    await order(page)
    await terminal(second).login('3851')
    await expect(terminal(second).button(/A03/)).not.toContainText('空闲')
    await host.stop()
    await Promise.all(
      clients.map(async (p) => {
        await expect(p.getByText(/暂停交易/)).toBeVisible({ timeout: 12000 })
      }),
    )
    await expect(terminal(second).button(/A03/)).toBeDisabled()
    await second.screenshot({ path: info.outputPath('host-paused.png') })
    await host.restart()
    await Promise.all(clients.map((p) => expect(terminal(p).pad).toBeVisible({ timeout: 12000 })))
    await page.close()
    const cashier = terminal(second)
    await cashier.login('3851')
    await cashier.button(/A03/).click()
    await cashier.button('现金结账').click()
    await expect(second.getByText(/12\.95/).first()).toBeVisible()
    await cashier.button('$30').click()
    await cashier.button('确认收款').click()
    await expect(second.getByText(/找零.*17\.05/).first()).toBeVisible()
  } finally {
    await second.context().close()
  }
})

test('M5 L02 · racing checkout, dropped response and one committed payment', async ({
  page,
  station,
  browser,
}) => {
  const second = await paired(browser, page, station)
  try {
    await order(page)
    await second.goto(station)
    const local = terminal(page),
      remote = terminal(second)
    await remote.login('3851')
    await remote.button(/A03/).click()
    await remote.button('现金结账').click()
    await remote.button('正好').click()
    await local.button('现金结账').click()
    await local.button('正好').click()
    const attempts = await lose(page, 'cash', true)
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    await second.route('**/api/commands', async (route) => {
      await gate
      await route.continue()
    })
    const cash = second.waitForRequest(
      (r) => r.url().endsWith('/api/commands') && r.postDataJSON().kind === 'cash',
    )
    const result = second.waitForResponse(
      (r) => r.url().endsWith('/api/commands') && r.request().postDataJSON().kind === 'cash',
    )
    try {
      await remote.button('确认收款').click()
      await cash
      await local.button('确认收款').click()
      await expect(local.button('核对原结果')).toBeEnabled()
    } finally {
      release()
    }
    expect((await (await result).json()).ok).toBe(false)
    await page.reload()
    await local.login('0358')
    await local.button('核对原结果').click()
    await expect(page.getByRole('status')).toContainText('现金结账已确认')
    await expect(page.getByText('$12.95', { exact: true }).first()).toBeVisible()
    expect(attempts).toHaveLength(1)
  } finally {
    await second.context().close()
  }
})

test('M5 I05 I06 · failed replacement keeps a draft, successful replacement only transfers access', async ({
  page,
  station,
  browser,
}) => {
  const second = await paired(browser, page, station)
  try {
    const a = terminal(page),
      b = terminal(second)
    await second.goto(station)
    await a.login('0358')
    await a.button('开启营业日').click()
    await expect(a.button(/A03/)).toContainText('空闲')
    await a.button(/A03/).click()
    await confirmTable(page, 2)
    await a.button(/C12/).click()
    await a.button(/酸辣汤/).click()
    await expect(b.pad).toBeVisible()
    await second.keyboard.type('9731')
    await expect(second.getByRole('alert')).toContainText('PIN 无效')
    await a.button(/炒饭/).click()
    await expect(a.button(/加入订单.*14.45/)).toBeEnabled()
    await b.login('0358')
    await expect(a.pad).toBeVisible()
    await expect(a.button(/加入订单/)).toHaveCount(0)
    await expect(b.button(/A03/)).toBeVisible()
    await expect(second.getByRole('dialog')).toHaveCount(0)
    await expect(a.pad).toBeVisible()
    await page.keyboard.type('0358')
    await expect(a.button(/加入订单.*14.45/)).toBeEnabled()
    await expect(b.pad).toBeVisible()
    await b.login('0358')
    await expect(a.pad).toBeVisible()
    await b.button('员工与设备').click()
    const signout = second.waitForResponse(
      (r) => r.url().endsWith('/api/identity') && r.request().postDataJSON().action === 'logoutAll',
    )
    await b.button('退出全部会话').click()
    expect((await (await signout).json()).ok).toBe(true)
    await expect(b.pad).toBeVisible()
    await expect(a.pad).toBeVisible()
    await a.login('0358')
    await expect(a.button(/A03/)).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    await second.context().close()
  }
})

for (const scenario of ['stale', 'demote', 'disable']) {
  const pending = scenario !== 'stale'
  const disable = scenario === 'disable'
  test(
    disable
      ? 'M5 D06 I06 · disable cashier with unknown cash result, owner verifies without replay'
      : pending
        ? 'M5 D06 · removing cash permission after a lost response preserves the handoff'
        : 'M5 A03 · removing cash permission invalidates the open checkout',
    async ({ page, station, browser }) => {
      const second = await paired(browser, page, station)
      try {
        const owner = terminal(page),
          cashier = terminal(second)
        await order(page)
        if (!pending) await second.routeWebSocket('**/api/events*', (socket) => socket.close())
        await second.goto(station)
        await cashier.login('3851')
        await cashier.button(/A03/).click()
        await cashier.button('现金结账').click()
        await cashier.button('正好').click()
        await expect(cashier.button('确认收款')).toBeEnabled()
        const attempts = pending ? await lose(second, 'cash', true) : []
        // Hold background refresh until the stale checkout reaches the server.
        if (!pending) await second.route(/\/api\/(identity|state)$/, () => undefined)
        if (pending) {
          await cashier.button('确认收款').click()
          await expect(cashier.button('核对原结果')).toBeVisible()
        }
        await owner.button('员工与设备').click()
        const row = page.getByRole('article').filter({ hasText: '陈小林' })
        await row.getByRole('button', { name: disable ? '停用' : '编辑', exact: true }).click()
        if (!disable) await page.getByLabel('岗位').selectOption('server')
        await page.getByLabel('原因').fill('调整值班安排')
        await page.getByLabel('管理人员 PIN').fill('0358')
        await owner.button(disable ? '停用员工' : '编辑员工').click()
        if (!pending) {
          await expect(row).toContainText('服务员')
          const rejected = second.waitForResponse((r) => r.url().endsWith('/api/commands'))
          await cashier.button('确认收款').click()
          const denied = await rejected
          expect(denied.status()).toBe(401)
          attempts.push(denied.request().postDataJSON().commandId)
          await second.unroute(/\/api\/(identity|state)$/)
        }
        await expect(cashier.pad).toBeVisible({ timeout: 12000 })
        await expect(cashier.button('确认收款')).toHaveCount(0)
        await expect(cashier.button('核对原结果')).toHaveCount(0)
        await owner.button('返回收银').click()
        if (disable) {
          await second.keyboard.type('3851')
          await expect(second.getByRole('alert')).toContainText('PIN 无效')
        } else {
          await cashier.login('3851')
          await expect(second.getByText(/请交由有权限的员工核实/)).toBeVisible()
          await expect(second.locator('body')).toContainText(attempts[0]!)
          await expect(cashier.button('用原命令重试')).toHaveCount(0)
          await expect(cashier.button('核对原结果')).toHaveCount(0)
          await expect(cashier.button(/A03/)).toBeEnabled()
          await cashier.button(/A05/).click()
          await confirmTable(second, 2)
          await expect(cashier.button(/C12/)).toBeVisible()
          await expect(cashier.button('现金结账')).toHaveCount(0)
        }
        if (pending) {
          await owner.button('异常交易核对').click()
          await owner.button('高级查询').click()
          await page.getByLabel('命令号').fill(attempts[0]!)
          await page.route('**/api/receipt', (r) => r.abort(), { times: 1 })
          await owner.button('查询回执').click()
          await expect(page.getByText(/仍未核实/)).toBeVisible()
          await owner.button('查询回执').click()
          await expect(page.getByText('已提交', { exact: true })).toBeVisible()
          await expect(page.getByText(/收款流水/)).toBeVisible()
          await expect(owner.button('用原命令重试')).toHaveCount(0)
          expect(attempts).toHaveLength(1)
        } else {
          await expect(owner.button('现金结账')).toBeEnabled()
          await owner.button('现金结账').click()
          await expect(owner.button('正好')).toBeVisible()
        }
      } finally {
        await second.context().close()
      }
    },
  )
}

test('M5 I05 I06 A10 · approval expiry, touch renewal and idle lock never transfer approval', async ({
  page,
  station,
  browser,
}) => {
  const second = await paired(browser, page, station)
  try {
    await order(page)
    const a = terminal(page),
      b = terminal(second)
    await page.keyboard.press('F12')
    await a.login('3850')
    await second.goto(station)
    await b.login('0358')
    await a.button(/A03/).click()
    await a.button('优惠').click()
    await page.getByLabel('优惠值').fill('100')
    await page.getByLabel('操作原因').fill('服务补偿')
    let commands = 0
    page.on('request', (r) => {
      if (r.url().endsWith('/api/commands')) commands++
    })
    const step = async (name: string, action: string) => {
      const response = page.waitForResponse(
        (r) => r.url().endsWith('/api/approval') && r.request().postDataJSON().action === action,
      )
      await a.button(name).click()
      const { expiresAt } = await (await response).json()
      return expiresAt as number
    }
    const expired = page.getByText('批准已超时，请取消并重新申请')
    const manager = page.getByRole('group', { name: '请输入经理 PIN' })
    const begin = async () => {
      const deadline = await step('确认优惠', 'begin')
      await expect(manager).toBeVisible()
      return deadline
    }
    const verify = async () => {
      await page.keyboard.type('0358')
      const deadline = await step('验证身份', 'verify')
      await expect(a.button('批准并执行')).toBeEnabled()
      return deadline
    }
    const waiting = await begin()
    await page.clock.setFixedTime(waiting - 500)
    await page.keyboard.type('0')
    await expect(page.getByText('验证剩余时间 · 1 s')).toBeVisible()
    await page.clock.setFixedTime(waiting)
    await expect(expired).toBeVisible()
    await expect(manager).toHaveCount(0)
    await a.button('取消批准').click()
    await page.clock.setFixedTime(Date.now())
    await begin()
    const confirmed = await verify()
    await page.clock.setFixedTime(confirmed - 500)
    await expect(page.getByText('确认剩余时间 · 1 s')).toBeVisible()
    await page.clock.setFixedTime(confirmed)
    await expect(expired).toBeVisible()
    await expect(a.button('批准并执行')).toHaveCount(0)
    await a.button('取消批准').click()
    const now = Date.now()
    await page.clock.setFixedTime(now)
    await begin()
    await verify()
    await expect(b.button(/周店主/)).toBeVisible()
    await expect(page.getByRole('dialog').last()).toContainText('吴小松')
    await page.clock.setFixedTime(now + 290000)
    const warning = page.getByText(/即将锁屏，触摸继续/)
    await expect(warning).toContainText('10 s')
    await page.touchscreen.tap(2, 2)
    await expect(warning).toHaveCount(0)
    await page.clock.setFixedTime(now + 300000)
    await expect(a.pad).toHaveCount(0)
    await page.clock.setFixedTime(now + 590000)
    await expect(a.pad).toBeVisible()
    await a.login('3851')
    await expect(a.button(/A03/)).toBeVisible()
    await expect(a.button('批准并执行')).toHaveCount(0)
    await expect(a.button('确认优惠')).toHaveCount(0)
    expect(commands).toBe(0)
    await expect(b.button(/周店主/)).toBeVisible()
  } finally {
    await second.context().close()
  }
})

test('M5 D04 · device lock choices stay local and server settings permit language only', async ({
  page,
  station,
  browser,
}) => {
  const second = await paired(browser, page, station)
  try {
    const a = terminal(page),
      b = terminal(second)
    await a.login('0358')
    await a.button('员工与设备').click()
    await a.button('设备管理').click()
    const other = page.getByRole('article').filter({ hasText: '分台' })
    const main = page.getByRole('article').filter({ hasNotText: '分台' })
    await other.getByRole('button', { name: '设备设置' }).click()
    const timeout = page.getByLabel('空闲锁屏')
    const mode = page.getByLabel('锁屏模式')
    const durations = ['30', '60', '120', '300', '600', '900']
    await expect(timeout.locator('option')).toHaveCount(durations.length)
    for (const value of durations) {
      await timeout.selectOption(value)
      await expect(timeout).toHaveValue(value)
    }
    for (const [home, seconds] of [
      ['quick', '300'],
      ['front', '300'],
      ['pickup', '120'],
      ['floor', '60'],
    ] as const) {
      await page.getByLabel('默认首页').selectOption(home)
      await a.button('恢复默认').click()
      await expect(timeout).toHaveValue(seconds)
      await expect(mode).toHaveValue(home === 'floor' ? 'complete' : 'idle')
    }
    for (const name of [
      '送厨',
      '立即叫起',
      '保存并退出',
      '转桌',
      '合桌',
      '确认找零',
      '取餐交付',
      '允许送厨并继续',
    ]) {
      const item = page.getByRole('checkbox', { name, exact: true })
      await expect(item).toBeChecked()
      await item.uncheck()
      await expect(item).not.toBeChecked()
      if (name === '合桌') await item.check()
    }
    await timeout.selectOption('30')
    await page.getByLabel('原因').fill('副机交班')
    await page.getByLabel('管理人员 PIN').fill('0358')
    await a.button('保存设备设置').click()
    await expect(other).toContainText('堂食')
    await main.getByRole('button', { name: '设备设置' }).click()
    await expect(timeout).toHaveValue('300')
    await expect(mode).toHaveValue('idle')
    await a.button('取消').click()
    await other.getByRole('button', { name: '设备设置' }).click()
    await expect(timeout).toHaveValue('30')
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1)
    await expect(page.getByRole('checkbox', { name: '合桌' })).toBeChecked()
    await second.goto(station)
    await b.login('3850')
    await b.button('设置').click()
    await expect(b.button('本机设置')).toHaveCount(0)
    await expect(second.getByLabel('空闲锁屏')).toHaveCount(0)
    await b.button('English').click()
    await second.keyboard.press('F12')
    await expect(second.getByRole('group', { name: 'Enter staff PIN' })).toBeVisible()
    await expect(a.button('保存设备设置')).toBeVisible()
  } finally {
    await second.context().close()
  }
})
