import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tooling/e2e',
  workers: 1,
  timeout: 45000,
  expect: { timeout: 6000 },
  use: { channel: 'msedge', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  projects: [
    [1024, 768],
    [1280, 800],
    [1366, 768],
    [1920, 1080],
  ].map(([width = 0, height = 0]) => ({ name: String(width), use: { viewport: { width, height } } })),
})
