import assert from 'node:assert/strict'
import test from 'node:test'
import { runChecks } from './check.mjs'

test('L3 builds shared packages once, checks every browser case and finishes with recovery', () => {
  const commands = []
  runChecks('full', (args) => commands.push(args.join(' ')))
  assert.deepEqual(commands, [
    'shared',
    'exec tsc -p tsconfig.json',
    'lint',
    'boundaries',
    'format:check',
    'exec node --test tooling/m4-evidence.test.mjs tooling/m5/service.test.ts tooling/m5/bundle.test.mjs tooling/m5/electron.test.mjs tooling/check.test.mjs',
    'exec vitest run',
    '-r --filter ./apps/* build',
    'exec playwright test',
    'exec node tooling/m4-recovery.mjs',
    'exec node tooling/m5/restore.mjs',
    'exec node tooling/m5/dinner.mjs',
  ])
})

test('L2 isolates evidence and includes dinner, accounts and recovery', () => {
  const commands = []
  runChecks('integration', (args) => commands.push(args.join(' ')))
  assert.match(
    commands.at(-2),
    /dinner.spec.ts.*m5-accounts.spec.ts.*--output=.local\/test\/integration/,
  )
  assert.match(commands.at(-1), /m4-recovery/)
})

test('failed steps stop the run and unknown levels cannot downgrade a full check', () => {
  let calls = 0
  assert.throws(
    () =>
      runChecks('full', () => {
        if (++calls === 2) throw new Error('failed')
      }),
    /failed/,
  )
  assert.equal(calls, 2)
  assert.throws(() => runChecks('typo', () => {}))
})
