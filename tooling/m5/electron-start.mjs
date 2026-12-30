import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { target } from './electron-policy.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
export function launch(origin, probe) {
  target(origin)
  const profile = probe ? join(probe.dir, 'profile') : join(root, '.local', 'electron-terminal')
  mkdirSync(profile, { recursive: true })
  const version = '45.8.3'
  const runtime = join(root, '.local', 'electron-' + version, 'runtime', 'electron.exe')
  const main = join(root, 'tooling', 'm5', probe ? 'electron-hidden.mjs' : 'electron.mjs')
  const env = { ...process.env, DINEHALO_ORIGIN: origin, DINEHALO_STEP: probe?.step ?? '' }
  for (const key of Object.keys(env))
    if (/^(ELECTRON_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)) delete env[key]
  return new Promise((resolve, reject) => {
    const child = spawn(runtime, [main, '--user-data-dir=' + profile], {
      cwd: root,
      env,
      windowsHide: true,
      stdio: 'inherit',
      ...(probe ? { timeout: 30000 } : {}),
    })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(Error('Terminal exited with ' + code))))
  })
}
if (import.meta.main) {
  try {
    await launch(process.argv[2])
  } catch {
    console.error('Cannot start terminal. Check the trusted Store Core origin and verified runtime.')
    process.exitCode = 1
  }
}
