import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

test.use({ hasTouch: true })
test('M5 I04 A05 · PIN keyboard, touch, explicit approval and duplicate guard', async ({
  page,
}, info) => {
  const root = resolve('apps/pos')
  const { createServer } = createRequire(resolve(root, 'package.json'))('vite')
  const server = await createServer({
    root,
    configFile: false,
    cacheDir: info.outputPath('vite-cache'),
    server: { host: '127.0.0.1', port: 0, hmr: false },
    optimizeDeps: {
      noDiscovery: true,
      include: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom/client'],
    },
    plugins: [
      {
        name: 'isolated-pin-test',
        enforce: 'pre',
        load(id: string) {
          if (!id.endsWith('/src/main.tsx')) return
          return `
          import {createRoot} from 'react-dom/client'
          import {PinPad} from './identity/PinPad.tsx'
          import './style.css'
          const approval = location.search === '?approve'
          let calls = 0
          createRoot(document.getElementById('root')).render(
            <PinPad language={approval ? 'en' : 'zh'} mode={approval ? 'approval' : 'login'}
              length={approval ? 6 : 4} onSubmit={async pin => {
                document.title = (++calls) + '/' + (pin === (approval ? '035829' : '0358'))
                if (calls === 1 && !approval) throw Error('private')
                await new Promise(() => {})
              }} />
          )
        `
        },
      },
    ],
  })
  try {
    await server.listen()
    const url = server.resolvedUrls.local[0]
    await page.goto(url)
    await expect(page.getByRole('group', { name: '请输入员工 PIN' })).toBeVisible()
    await page.keyboard.type('036')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('58')
    await expect(page).toHaveTitle('1/true')
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.locator('body')).not.toContainText('private')
    await page.keyboard.type('03580358')
    await expect(page).toHaveTitle('2/true')
    await page.goto(url + '?approve')
    const submit = page.getByRole('button', { name: 'Approve and execute' })
    await expect(submit).toBeDisabled()
    await page.getByRole('button', { name: '8', exact: true }).tap()
    await page.getByRole('button', { name: 'Clear' }).tap()
    for (const name of '035829') await page.getByRole('button', { name, exact: true }).tap()
    await expect(submit).toBeEnabled()
    await expect(page.locator('body')).not.toContainText('035829')
    await expect(page).not.toHaveTitle('1/true')
    await submit.tap()
    await expect(submit).toBeDisabled()
    await expect(page).toHaveTitle('1/true')
  } finally {
    await server.close()
  }
})
