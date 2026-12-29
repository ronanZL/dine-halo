import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'

export async function confirmTable(page: Page, guests: number) {
  await page.getByLabel('用餐人数', { exact: true }).fill(String(guests))
  await page.getByRole('button', { name: '确认开桌', exact: true }).click()
}

// Keep immediate release assertions from M1–M3, with automatic clearing explicitly enabled.
export async function enableAutoClear(page: Page, url: string) {
  const response = await page.request.post(url + '/api/commands', {
    data: { kind: 'clearMode', commandId: randomUUID(), terminal: 'POS-01', version: 1, mode: 'auto' },
  })
  expect(await response.json()).toMatchObject({ ok: true })
}
