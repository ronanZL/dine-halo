import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test as base, type Page, type TestInfo } from '@playwright/test'
import { serve } from '../../apps/pos/test/preview.ts'
import type * as Core from '../../apps/store-core/src/server.ts'
import type { State } from '../../packages/contracts/src/index.ts'
import { confirmTable } from './dining.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
export const test = base.extend<{
  store: { url: string; read: () => Promise<State>; restart: () => Promise<void> }
}>({
  store: async ({ page }, use) => {
    const root = join(process.cwd(), '.local', 'test')
    mkdirSync(root, { recursive: true })
    const dbPath = join(mkdtempSync(join(root, 'service-')), 'store.sqlite')
    let app = await createServer({ dbPath })
    const host = '127.0.0.1'
    const target = await app.listen({ host, port: 0 })
    const pos = await serve(target)
    const restart = async () => {
      await app.close()
      app = await createServer({ dbPath })
      await app.listen({ host, port: Number(new URL(target).port) })
      await page.reload()
    }
    const read = async (): Promise<State> => (await page.request.get(pos.url + '/api/state')).json()
    try {
      await page.goto(pos.url)
      await button(page, '开启营业日').click()
      await expect(button(page, /A03/)).toContainText('空闲')
      await use({ url: pos.url, read, restart })
    } finally {
      await page.close()
      await pos.close()
      await app.close()
    }
  },
})

export const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })
export const choose = (page: Page, field: string, label: string) =>
  page.getByRole('combobox', { name: field, exact: true }).selectOption({ label })
export async function openTable(page: Page, table: RegExp) {
  await button(page, table).tap()
  await confirmTable(page, 3)
  await expect(button(page, '调整人数')).toBeVisible()
}
export async function shoot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + '.png') })
  const overflow = await page
    .locator('main, header, aside, .workspace, .modal, .table-tile, .billing-columns section')
    .evaluateAll((nodes) =>
      nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
    )
  expect(overflow).toEqual([])
}
