import { execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'

export function runChecks(level, run) {
  if (level !== 'full' && level !== 'integration') throw new Error('Unknown check level')
  run(['shared'])
  run(['exec', 'tsc', '-p', 'tsconfig.json'])
  run(['lint'])
  run(['boundaries'])
  run(['format:check'])
  run([
    'exec',
    'node',
    '--test',
    'tooling/m4-evidence.test.mjs',
    'tooling/m5/service.test.ts',
    'tooling/m5/bundle.test.mjs',
    'tooling/m5/electron.test.mjs',
    'tooling/check.test.mjs',
  ])
  run(['exec', 'vitest', 'run'])
  run(['-r', '--filter', './apps/*', 'build'])
  const browser = ['exec', 'playwright', 'test']
  if (level === 'integration') {
    browser.push(
      'dinner.spec.ts',
      'm4-launch.spec.ts',
      'm4-trial.spec.ts',
      'm5-accounts.spec.ts',
      'm5-pin.spec.ts',
      '--output=.local/test/integration',
    )
  }
  run(browser)
  run(['exec', 'node', 'tooling/m4-recovery.mjs'])
  if (level === 'full') {
    run(['exec', 'node', 'tooling/m5/restore.mjs'])
    run(['exec', 'node', 'tooling/m5/dinner.mjs'])
  }
}

if (import.meta.main) {
  const level = process.argv[2]
  const pnpm = process.env.npm_execpath
  if (!pnpm) throw new Error('Run via pnpm check or pnpm check:integration')
  const elapsed = (start) => ((performance.now() - start) / 1000).toFixed(1) + 's'
  const total = performance.now()
  try {
    runChecks(level, (args) => {
      const start = performance.now()
      try {
        execFileSync(process.execPath, [pnpm, ...args], { stdio: 'inherit' })
      } finally {
        console.log('[timing]', elapsed(start), 'pnpm', ...args)
      }
    })
  } finally {
    console.log('[timing]', elapsed(total), level)
  }
}
