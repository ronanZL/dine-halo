import { expect, test } from '@playwright/test'
import { startTrial } from '../m4-trial.ts'
import type { State } from '../../packages/contracts/src/index.ts'

test('M4 trial · isolated dinner, missing cash acknowledgement and restart before retry', async ({
  page,
}) => {
  const trial = await startTrial()
  const state = async (): Promise<State> => (await page.request.get(trial.url + '/api/state')).json()
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' })
  try {
    const initial = await state()
    expect(initial.groups).toMatchObject([{ guests: 4, due: 5801 }])
    expect(initial.splits![0]!.bills.map((b) => b.total)).toEqual([2200, 1701, 1900])
    expect(initial.tasks).toHaveLength(5)
    await page.goto(trial.url)
    await button(/^A03/).click()
    await button('进入 A03 原单').click()
    await button('按账收款').click()
    await page.getByRole('checkbox', { name: '账单 1', exact: true }).check()
    await page.getByLabel('交入现金', { exact: true }).fill('25')
    const retries: string[] = []
    await page.route('**/api/commands', async (route) => {
      const request = route.request()
      if (request.postDataJSON().kind !== 'confirmCash') return route.continue()
      retries.push(request.postData()!)
      if (retries.length > 1) return route.continue()
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort()
    })
    await button('确认收款').click()
    await expect(button('用原命令重试').first()).toBeVisible()
    const after = await state()
    expect(after.settlements).toMatchObject([{ paid: 2200, change: 300 }])
    await trial.restart()
    await page.reload()
    await button('用原命令重试').first().click()
    await expect(button('用原命令重试')).toHaveCount(0)
    expect(retries).toEqual([retries[0], retries[0]])
    expect((await state()).settlements).toEqual(after.settlements)
    const fresh = await startTrial('open')
    try {
      const empty: State = await (await page.request.get(fresh.url + '/api/state')).json()
      expect(empty.orders).toHaveLength(0)
      expect(empty.days[0]!.id).not.toBe(initial.days[0]!.id)
      expect((await state()).groups).toMatchObject([{ due: 3601 }])
    } finally {
      await fresh.close()
    }
  } finally {
    await trial.close()
  }
})
