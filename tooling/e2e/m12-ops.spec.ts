import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import type * as Core from '../../apps/store-core/src/server.ts'

const compiled = '../../apps/store-core/dist/server.js'
const { createServer }: typeof Core = await import(compiled)
test.use({ trace: 'off', screenshot: 'off', hasTouch: true })

test('M8 handover and M12 maintenance, scoped support and manual renewal', async ({ page }, info) => {
  const root = join(process.cwd(), '.local', 'test')
  mkdirSync(root, { recursive: true })
  const app = await createServer({
    dbPath: join(mkdtempSync(join(root, 'm12-ops-')), 'store.sqlite'),
    store: true,
    webRoot: join(process.cwd(), 'apps/pos/dist'),
  })
  try {
    const target = await app.listen({ host: '127.0.0.1', port: 0 })
    const setup = await page.request.post(target + '/api/identity', {
      headers: { 'x-command-id': randomUUID() },
      data: { v: 1, action: 'setup', name: '周店主', newPin: '0358', confirm: '0358' },
    })
    expect(setup.ok()).toBe(true)
    await page.goto(target)
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const maintenancePage = async () => {
      await button('设置').click()
      await button('系统维护').tap()
    }
    await maintenancePage()
    const ops = page.locator('.ops-panel')
    const confirm = async (name: string, action: string) => {
      page.once('dialog', async (dialog) => {
        if (dialog.type() === 'confirm' && dialog.message().startsWith(action + ' · '))
          await dialog.accept()
        else await dialog.dismiss()
      })
      await button(name).click()
    }
    const maintenance = '打烊后暂停接单并进入维护'
    const release = '已完成核对，恢复营业'
    await confirm(maintenance, 'prepare')
    await expect(button(release)).toBeVisible()
    await confirm(release, 'release')
    await expect(button(maintenance)).toBeVisible()
    await expect(ops.getByText(/未开通/)).toBeVisible()
    await confirm('开通或续期 30 天', 'renew')
    await expect(ops.getByText(/renew · 成功/)).toBeVisible()
    await expect(ops.getByText(/未开通/)).toHaveCount(0)
    await ops.getByLabel('工单号').fill('DEMO-OPS-01')
    await confirm('授权 30 分钟', 'grant')
    await expect(ops.getByText(/DEMO-OPS-01 · 截止/)).toBeVisible()
    await confirm('只读诊断', 'inspect')
    await expect(ops.getByRole('status')).toContainText('"shifts":0')
    await expect(ops.getByRole('status')).not.toContainText('周店主')
    await page.screenshot({ path: info.outputPath('m12-inspect.png') })
    await confirm('撤销授权', 'revoke')
    await expect(button('只读诊断')).toHaveCount(0)
    await expect(ops.getByLabel('工单号')).toBeVisible()
    await button('堂食').click()
    await button('开启营业日').click()
    await button('钱箱').click()
    const shift = page.locator('.m8:visible')
    async function configure(name: string, blind: boolean) {
      await button('设置').click()
      await button('钱箱管理').click()
      await shift.getByLabel('钱箱名称').fill(name)
      await shift.getByLabel('绑定工位').selectOption({ index: 1 })
      if (!blind) {
        await button('＋ 新增钱箱').click()
        await shift.getByLabel('钱箱名称').fill('同工位冲突')
        await expect(button('保存钱箱配置')).toBeDisabled()
        await button('撤销修改').click()
        await shift.getByLabel('钱箱名称').fill(name)
        await shift.getByLabel('绑定工位').selectOption({ index: 0 })
      }
      await shift.getByLabel('默认备用金', { exact: true }).fill('100')
      await shift.getByLabel('清点方式').selectOption(blind ? 'yes' : 'no')
      await button('保存钱箱配置').click()
      await expect(shift).toContainText('已登记 · 钱箱配置')
      await button('钱箱').click()
      await button('开班').click()
      await expect(shift.getByLabel('实际备用金', { exact: true })).toHaveValue('100')
    }
    await configure('前台A', false)
    await button('确认开班').click()
    await expect(shift).toContainText('前台A')
    await expect(shift).toContainText('当班')
    await expect(shift.locator('.m8-balance strong')).toContainText('$100.00')
    await maintenancePage()
    await expect(ops.getByText(/营业中 1 · 未结班 1/)).toBeVisible()
    await confirm(maintenance, 'prepare')
    await expect(ops.getByRole('status')).toContainText('操作被拒绝')
    await expect(button(release)).toHaveCount(0)
    await button('钱箱').click()
    await button('交班').click()
    const guide = shift.locator('.m8-handover')
    const submit = async (name: string) => {
      await guide.getByRole('button', { name, exact: true }).tap()
      await guide.getByRole('button', { name: '确认提交', exact: true }).click()
    }
    await expect(guide).toContainText('理论 $100.00')
    await submit('结束收款并清点')
    await button('按面额').click()
    await guide.getByLabel('$20.00 数量', { exact: true }).fill('5')
    await expect(guide).toContainText('合计 $100.00')
    await button('按总额').click()
    await guide.getByLabel('实点金额', { exact: true }).fill('99.60')
    await submit('提交实点')
    await expect(button('提交复点')).toBeVisible()
    await expect(guide.getByLabel('复点金额', { exact: true })).toHaveValue('')
    await guide.getByLabel('复点金额', { exact: true }).fill('99.60')
    await submit('提交复点')
    await expect(guide).toContainText('差异 −$0.40')
    await guide.getByLabel('差异说明').fill('待核对测试备用金')
    await guide.getByLabel('跟进期限').fill('2030-01-01')
    await submit('经理复核')
    await submit('交班人签字')
    await submit('接班人确认')
    await expect(button('打印交班报告')).toBeVisible()
    await expect(guide).toContainText('待核对测试备用金')
    await page.screenshot({ path: info.outputPath('m8-handover.png') })
    await page.emulateMedia({ media: 'print' })
    const printed = page.locator('body > .m8-print-only')
    await expect(printed).toBeVisible()
    await expect(printed).toContainText('前台A')
    await expect(printed).toContainText('差异 −$0.40')
    await expect(printed).toContainText('待核对测试备用金')
    await page.emulateMedia({ media: 'screen' })
    await expect(printed).toBeHidden()
    await button('返回钱箱').click()
    await button('班次').click()
    await expect(shift.locator('.m8-shift-row').filter({ hasText: '前台A' })).toContainText('已交接')
    await maintenancePage()
    await expect(ops.getByText(/营业中 1 · 未结班 0/)).toBeVisible()
    // A blind count must recover from the server without re-entering the float.
    await button('钱箱').click()
    await configure('前台B', true)
    await shift.getByLabel('实际备用金', { exact: true }).fill('120.40')
    await button('确认开班').click()
    await button('交班').click()
    await submit('结束收款并清点')
    await expect(guide.getByLabel('实点金额', { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type('0358')
    await expect(guide.getByLabel('实点金额', { exact: true })).toBeVisible()
    await expect(shift).not.toContainText('$120.40')
    await expect(guide).toContainText('前台B')
    await button('按面额').click()
    await guide.getByLabel('$20.00 数量', { exact: true }).fill('6')
    await submit('提交实点')
    await expect(guide).toContainText('差异 −$0.40')
    await expect(button('提交复点')).toBeVisible()
  } finally {
    await page.close()
    await app.close()
  }
})
