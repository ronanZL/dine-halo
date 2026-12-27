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

test('M2.6 · 8,4: continuous seat selection and two terminals editing the same sent portion', async ({
  page,
  context,
}, info) => {
  const dir = join(process.cwd(), '.local', 'test')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(mkdtempSync(join(dir, 'terminals-')), 'store.sqlite')
  const app = await createServer({ dbPath, approvalMode: 'tiered' })
  const pos = await serve(await app.listen({ host: '127.0.0.1', port: 0 }))
  const peer = await context.newPage()
  const click = async (name: string | RegExp) => button(page, name).click()
  const state = async (): Promise<State> => (await page.request.get(pos.url + '/api/state')).json()
  const gate = Promise.withResolvers<void>()
  const errors: string[] = []
  for (const p of [page, peer]) p.on('pageerror', (error) => errors.push(error.message))
  try {
    await page.goto(pos.url)
    await click('开启营业日')
    await click(/A03/)
    await click('确认开桌')
    await click(/T01/)
    await expect(button(page, '编辑第 1 份')).toContainText('全桌共享')
    await click('2 号座')
    for (const n of [2, 3]) {
      await click(/C12/)
      await click(/蛋花汤/)
      await click(/加入订单.*12.95/)
      await expect(button(page, '编辑第 ' + n + ' 份')).toContainText('2 号座')
    }
    const draft = (await state()).orders[0]!
    expect(new Set(draft.portions.map((p) => p.id)).size).toBe(3)
    await click('编辑第 2 份')
    await page.getByRole('dialog').getByRole('button', { name: '全桌共享' }).click()
    await click('保存修改')
    await click('提交厨房')
    await click('确认提交')
    await expect(button(page, '现金结账')).toBeEnabled()
    const sent = await state()
    expect(sent.tasks.map((t) => t.seatNo)).toEqual([null, null, 2])
    await click('编辑第 2 份')
    await page.getByRole('dialog').getByRole('button', { name: '1 号座' }).click()
    await click('保存修改')
    await expect(button(page, '编辑第 2 份')).toContainText('1 号座')
    const seated = await state()
    expect(seated.orders[0]?.portions.map((p) => p.seatNo)).toEqual([null, 1, 2])
    expect(seated.orders[0]?.check).toEqual(sent.orders[0]?.check)
    expect(seated.tasks).toEqual(sent.tasks)
    expect(seated.stock).toEqual(sent.stock)
    expect(seated.tickets).toEqual([])
    await peer.goto(pos.url)
    await button(peer, /A03/).click()
    for (const p of [page, peer]) {
      await button(p, '编辑第 2 份').click()
      await button(p, p === page ? /酸辣汤/ : /炒饭/).click()
      await button(p, '核对改配').click()
      await p.getByLabel('操作原因').fill(p === page ? '客人换汤' : '客人换饭')
    }
    // Hold only the peer's outbound command. Both terminals really post the same version.
    await peer.route(
      '**/api/commands',
      async (route) => {
        await gate.promise
        await route.continue()
      },
      { times: 1 },
    )
    const requestSent = peer.waitForRequest('**/api/commands')
    const conflict = peer.waitForResponse('**/api/commands')
    await button(peer, '确认改配').click()
    const request = await requestSent
    await click('确认改配')
    await expect(button(page, '编辑第 2 份')).toContainText('酸辣汤')
    gate.resolve()
    const response = await conflict
    expect(response.status()).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
    const dialog = peer.getByRole('dialog')
    await expect(dialog).toContainText('另一台终端已更新此单')
    await expect(dialog).toContainText('酸辣汤 / 白饭')
    await expect(dialog).not.toContainText('酸辣汤 → 蛋花汤')
    await expect(dialog.getByRole('button', { name: '确认改配' })).toHaveCount(0)
    await peer.screenshot({ path: info.outputPath('conflict.png') })
    const saved = await state()
    expect(saved.tasks).toEqual(sent.tasks)
    expect(saved.tickets).toMatchObject([{ taskId: sent.tasks[1]!.id, reason: '客人换汤' }])
    const edits = saved.audit.filter((a) => a.kind === 'editPortion').slice(0, 2)
    expect(edits).toMatchObject([
      { terminal: request.postDataJSON().terminal, outcome: 'failure', detail: 'VERSION_CONFLICT' },
      { outcome: 'success' },
    ])
    expect(edits[0]?.terminal).not.toEqual(edits[1]?.terminal)
    await dialog.getByRole('button', { name: '返回订单核对' }).click()
    await button(peer, '编辑第 2 份').click()
    await expect(button(peer, /酸辣汤/)).toHaveAttribute('aria-pressed', 'true')
    await button(peer, /炒饭/).click()
    await button(peer, '核对改配').click()
    await peer.getByLabel('操作原因').fill('核对后只换饭')
    await button(peer, '确认改配').click()
    await expect(page.locator('aside h1')).toHaveText('$29.90')
    const final = await state()
    expect(final.orders[0]?.check).toMatchObject({ id: sent.orders[0]?.check?.id, due: 2990 })
    expect(final.orders[0]?.portions.map((p) => p.id)).toEqual(draft.portions.map((p) => p.id))
    expect(final.tickets).toMatchObject([
      saved.tickets[0]!,
      { taskId: sent.tasks[1]!.id, after: { choices: [{ id: 'hot' }, { id: 'fried' }] } },
    ])
    expect(final.tasks).toEqual(sent.tasks)
    expect(final.stock).toEqual(sent.stock)
    expect(errors).toEqual([])
  } finally {
    gate.resolve()
    await peer.close()
    await page.close()
    await pos.close()
    await app.close()
  }
})
