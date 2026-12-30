import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

type Entry = 'file' | 'missing' | 'linked' | 'other'

// Only inspect fixed paths inside this worktree. Never follow a junction into a live store.
export function inspect(path: string, bundle = 'm5-lab'): Entry {
  let location = fileURLToPath(new URL('../../', import.meta.url))
  const parts = ['.local', bundle, ...path.split('/')]
  for (const [i, part] of parts.entries()) {
    location = join(location, part)
    const stat = lstatSync(location, { throwIfNoEntry: false })
    if (!stat) return 'missing'
    if (stat.isSymbolicLink()) return 'linked'
    if (i === parts.length - 1) {
      if (!stat.isFile() || !stat.size) return 'other'
      return stat.nlink > 1 ? 'linked' : 'file'
    }
    if (!stat.isDirectory()) return 'other'
  }
  return 'missing'
}

export function checkLabPort(port: number) {
  if (!Number.isInteger(port) || port < 49152 || port > 65535) throw Error('Invalid lab port')
}

export function servicePreview(
  port: number,
  probe: (path: string) => Entry = inspect,
  runtimeOnly = false,
): string {
  checkLabPort(port)
  // Store Core resolves .env and .local relative to the package layout, not cwd.
  for (const path of ['.env', '.local']) {
    if (probe(path) !== 'missing') throw Error('Refusing dirty lab bundle: ' + path)
  }
  for (const path of [
    ...(runtimeOnly ? [] : ['DineHaloLab.exe']),
    'runtime/node.exe',
    'apps/store-core/dist/main.js',
    'apps/store-core/dist/platform/worker.js',
    'apps/pos/dist/index.html',
    'node_modules/better-sqlite3/prebuilds/win32-x64.node',
  ]) {
    const kind = probe(path)
    if (kind !== 'file') throw Error('Missing or invalid lab file: ' + path + ' (' + kind + ')')
  }
  return String.raw`<service>
  <id>DineHaloLab</id>
  <name>DineHalo Store Core (lab preview)</name>
  <description>Isolated Store Core service rehearsal</description>
  <executable>%BASE%\runtime\node.exe</executable>
  <arguments>"%BASE%\apps\store-core\dist\main.js"</arguments>
  <workingdirectory>%BASE%</workingdirectory>
  <env name="STORE_PORT" value="${port}"/>
  <env name="DINEHALO_ENV" value="store"/>
  <env name="DINEHALO_APPROVAL_MODE" value="relaxed"/>
  <startmode>Automatic</startmode>
</service>`
}

if (import.meta.main) {
  try {
    console.log(servicePreview(Number(process.argv[2])))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Bundle inspection failed')
    process.exitCode = 1
  }
}
