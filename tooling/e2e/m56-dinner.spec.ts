import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type * as Core from '../../apps/store-core/src/server.ts'
import type { State } from '../../packages/contracts/src/index.ts'
import { confirmTable } from './dining.ts'

const compiled = '../../apps/store-core/dist/server.js'
import { previousMerchant } from '../testing/legacy.ts'
const core: typeof Core = await import(compiled)
const createServer = previousMerchant(core.createServer)
test.use({ trace: 'off', screenshot: 'off', hasTouch: true, serviceWorkers: 'block' })

function pos(page: Page) {
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  const pad = page.getByRole('group', { name: '请输入员工 PIN' })
  const table = button(/^A03/)
  async function login(pin: string, employee: RegExp) {
    await expect(pad).toBeVisible()
    await page.keyboard.type(pin)
    await expect(button(employee)).toBeVisible()
  }
  return { button, login, pad, table }
}

test('M5 L06 · two paired stations, two C12 tasks and one closed day without public network', async ({
  page,
  browser,
}, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'm56-dinner-store-'))
  const core = await createServer({
    store: true,
    dbPath: join(dir, 'store.sqlite'),
    webRoot: join(process.cwd(), 'apps/pos/dist'),
  })
  const context = await browser.newContext({
    viewport: page.viewportSize(),
    hasTouch: true,
    serviceWorkers: 'block',
  })
  try {
    const origin = await core.listen({ host: '127.0.0.1', port: 0 })
    const entry = origin + '/?store=1'
    const floor = await context.newPage()
    const issues: string[] = []
    for (const terminal of [page, floor]) {
      terminal.on('pageerror', (error) => issues.push(error.name))
      await terminal.context().route('**/*', (route) => {
        if (new URL(route.request().url()).origin === origin) return route.continue()
        issues.push('non-store HTTP request')
        return route.abort('blockedbyclient')
      })
      await terminal.context().routeWebSocket(
        (url) => url.href !== origin.replace(/^http/, 'ws') + '/api/events?v=1',
        (socket) => {
          issues.push('non-store socket')
          return socket.close()
        },
      )
    }
    // Prepare fictional employees on the loopback host. Browser transactions use only the visible POS.
    async function identity(input: object, token = '') {
      const response = await page.request.post(origin + '/api/identity', {
        headers: {
          'X-Command-Id': randomUUID(),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        data: { v: 1, ...input },
      })
      const result = await response.json()
      expect(result.ok).toBe(true)
      return result
    }
    await identity({ action: 'setup', name: '周店主', newPin: '0358', confirm: '0358' })
    const owner = await identity({ action: 'login', pin: '0358' })
    for (const [role, name, pin] of [
      ['server', '吴服务员', '3850'],
      ['cashier', '陈收银员', '3851'],
    ]) {
      await identity(
        {
          action: 'create',
          role,
          name,
          newPin: pin,
          confirm: pin,
          temporary: false,
          adminPin: '0358',
          reason: '晚市演练',
        },
        owner.token,
      )
    }
    const code = await identity({ action: 'issuePair', name: '大厅点单机' }, owner.token)
    await identity({ action: 'logout' }, owner.token)
    const a = pos(floor),
      b = pos(page)
    await Promise.all([page.goto(entry), floor.goto(entry)])
    await floor.getByLabel('配对码', { exact: true }).fill(code.pairCode)
    await a.button('配对本机').tap()
    await b.login('3851', /陈收银员/)
    await b.button('开启营业日').tap()
    await expect(b.table).toContainText('空闲')
    await a.login('3850', /吴服务员/)
    await a.table.tap()
    await confirmTable(floor, 2)
    await a.button(/C12/).tap()
    await a.button(/蛋花汤/).tap()
    await expect(a.button(/白饭/)).toHaveAttribute('aria-pressed', 'true')
    await a.button(/加入订单.*12.95/).tap()
    await a.button(/C12/).tap()
    await a.button(/酸辣汤/).tap()
    await a.button(/炒饭/).tap()
    await a.button(/加入订单.*14.45/).tap()
    await expect(floor.getByText('$27.40', { exact: true })).toBeVisible()
    await a.button('提交厨房').tap()
    await a.button('确认提交').tap()
    await expect(a.pad).toBeVisible()
    await expect(b.table).toContainText('$27.40', { timeout: 12000 })
    await b.button('厨房').click()
    await expect(page.locator('.kitchen-progress-card')).toHaveCount(1, { timeout: 12000 })
    await expect(page.locator('.kitchen-progress-card')).toContainText('A03')
    await expect(
      page.locator('.kitchen-progress-status').getByText('待制作', { exact: true }),
    ).toHaveCount(6, { timeout: 12000 })
    await page.screenshot({ path: info.outputPath('l06-kitchen.png') })
    await b.button('堂食').click()
    await b.table.click()
    await b.button('现金结账').click()
    await b.button('$30').tap()
    await expect(page.getByRole('dialog')).toContainText('$2.60')
    await b.button('确认收款').press('Enter')
    await expect(page.getByRole('status')).toContainText('找零 $2.60')
    await expect(b.table).toContainText('待清台')
    await b.table.click()
    await expect(page.getByRole('dialog')).toContainText('找零 $2.60')
    await b.button('确认清台').click()
    await expect(b.table).toContainText('空闲')
    await expect(b.button('营业')).toHaveCount(0)
    await page.keyboard.press('F12')
    await b.login('0358', /周店主/)
    await b.button('营业').click()
    await b.button('日结').click()
    await b.button('确认日结').press('Enter')
    await expect(page.getByText(/已日结/)).toBeVisible()
    await page.reload()
    const snapshot = page.waitForResponse((r) => r.url() === origin + '/api/state' && r.ok())
    await b.login('0358', /周店主/)
    const state: State = await (await snapshot).json()
    await b.button('营业').click()
    await expect(page.getByText(/已日结/)).toBeVisible()
    await expect(page.getByText('$27.40', { exact: true })).toHaveCount(3)
    await page.screenshot({ path: info.outputPath('l06-sealed.png') })
    expect(state.days).toHaveLength(1)
    expect(state.days[0]!.closed).toBeTruthy()
    expect(state.days[0]!.report).toMatchObject({
      orders: 1,
      subtotal: 2740,
      tax: 0,
      due: 2740,
      tendered: 3000,
      change: 260,
      net: 2740,
      metrics: { guests: 2, payments: 1 },
    })
    expect(state.dining!.sessions).toHaveLength(0)
    expect(state.orders).toHaveLength(1)
    const order = state.orders[0]!
    expect(order.payment).toMatchObject({ paid: 2740, tendered: 3000, change: 260 })
    expect(state.tasks).toHaveLength(2)
    const tasks = [...state.tasks].sort((x, y) => x.snapshot.total - y.snapshot.total)
    for (const [index, price, rice] of [
      [0, 1295, '白饭'],
      [1, 1445, '炒饭'],
    ] as const) {
      const task = tasks[index]!
      expect(task).toMatchObject({
        tableId: 'A03',
        batchNo: 1,
        orderId: order.id,
        snapshot: { code: 'C12', total: price, tax: 0 },
      })
      expect(task.snapshot.choices.some((c) => c.zh.includes(rice))).toBe(true)
    }
    expect(new Set(tasks.map((t) => t.portionId)).size).toBe(2)
    const audit = (kind: string) => state.audit.filter((v) => v.kind === kind && v.outcome === 'success')
    for (const kind of ['seat', 'send', 'cash', 'clearTables', 'closeDay'])
      expect(audit(kind)).toHaveLength(1)
    expect(audit('seat')[0]!.actor).toBe(audit('send')[0]!.actor)
    expect(audit('send')[0]!.actor).not.toBe(audit('cash')[0]!.actor)
    expect(audit('send')[0]!.terminal).not.toBe(audit('cash')[0]!.terminal)
    expect(audit('cash')[0]!.actor).not.toBe(audit('closeDay')[0]!.actor)
    // Assert before a click can scroll a clipped item into view.
    const nav = page.getByRole('navigation')
    const actions = nav.getByRole('button')
    await expect(actions).toHaveCount(11)
    await expect(nav.getByRole('button', { name: '钱箱', exact: true })).toBeVisible()
    await expect(nav.getByRole('button', { name: '退出登录' })).toBeInViewport({
      ratio: 1,
      timeout: 1200,
    })
    for (const action of await actions.all()) {
      await expect(action).toBeInViewport({ ratio: 1 })
      await expect(action).toBeEnabled()
      await action.click({ trial: true })
    }
    await b.button('退出登录').tap()
    await expect(b.pad).toBeVisible()
    expect(issues).toEqual([])
  } finally {
    await context.close()
    await page.close()
    await core.close()
  }
})
