import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { servicePreview, inspect, checkLabPort } from './service.ts'
import { probeBundle } from './bundle-probe.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
const readJson = (path) => JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
const digest = (data) => createHash('sha256').update(data).digest('hex')
// GitHub release asset WinSW-x64.exe (winsw/winsw v2.15.0).
const winSW = '224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a'

export function parseBundle(args) {
  const [raw, option] = args
  const hash = option === '--service' ? winSW : undefined
  if (args.length !== 2 || (!hash && option !== '--runtime-only' && option !== '--probe'))
    throw Error('Specify port and --service, --runtime-only or --probe')
  const port = Number(raw)
  checkLabPort(port)
  return { port, hash, probe: option === '--probe' }
}

export function verifyWrapper(bytes) {
  if (digest(bytes) !== winSW) throw Error('WinSW digest mismatch')
  if (bytes.toString('ascii', 0, 2) !== 'MZ') throw Error('Invalid WinSW executable')
}

export function allowedFile(name) {
  if (/(^|\/)(\.|tests?\/|node_modules\/|examples?\/|benchmarks?\/)/i.test(name)) return false
  return (
    name === 'prebuilds/win32-x64.node' ||
    /\.(?:[mc]?js|json|html|css|woff2?|svg|png|ico|webp|jpe?g)$/i.test(name) ||
    /^(license|notice)(\.md|\.txt)?$/i.test(name)
  )
}

function checked(path) {
  const resolved = realpathSync(path)
  if (!resolved.startsWith(root)) throw Error('Source outside worktree')
  return resolved
}
function tree(source, target, relative = '') {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const from = join(source, entry.name)
    const into = join(target, entry.name)
    const name = relative + entry.name
    if (entry.isSymbolicLink()) throw Error('Unexpected linked resource ' + name)
    if (entry.isDirectory()) tree(from, into, name + '/')
    else if (entry.isFile() && allowedFile(name)) {
      mkdirSync(target, { recursive: true })
      copyFileSync(from, into)
    }
  }
}

// Recreate production edges from the installed pnpm graph, never copying its junctions.
function packages(stage) {
  const core = checked(join(root, 'apps/store-core'))
  const versions = new Map()
  const manifest = {}
  function visit(from, to) {
    const pkg = readJson(from)
    manifest[pkg.name + '@' + (pkg.version ?? 'workspace')] = true
    if (pkg.name.startsWith('@dinehalo/')) {
      mkdirSync(to, { recursive: true })
      copyFileSync(join(from, 'package.json'), join(to, 'package.json'))
      tree(checked(join(from, 'dist')), join(to, 'dist'))
    } else tree(from, to)
    const paths = createRequire(join(from, 'package.json')).resolve.paths
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) throw Error('Invalid package name')
      const folders = paths('production-package')
      const dir = folders
        .filter((p) => p.startsWith(root))
        .map((p) => join(p, name))
        .find((p) => existsSync(join(p, 'package.json')))
      if (!dir) throw Error('Missing production package ' + name)
      const source = checked(dir)
      if (versions.get(name) === source) continue
      const dest = join(versions.has(name) ? to : stage, 'node_modules', name)
      if (!versions.has(name)) versions.set(name, source)
      visit(source, dest)
    }
  }
  visit(core, join(stage, 'apps/store-core'))
  return Object.keys(manifest).sort()
}

async function build({ port, hash, probe }) {
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    process.versions.node !== readJson(root).engines.node
  )
    throw Error('Use the pinned Windows x64 Node runtime')
  mkdirSync(local, { recursive: true })
  if (lstatSync(local).isSymbolicLink()) throw Error('Linked lab root')
  const destination = join(local, hash ? 'm5-lab' : 'm5-runtime')
  if (!probe && existsSync(destination)) throw Error('Refusing to overwrite ' + destination)
  const stage = mkdtempSync(join(local, 'm5-bundle-'))
  if (hash) {
    const file = join(root, '.tools', 'WinSW-x64.exe')
    if (!existsSync(file))
      throw Error('Missing .tools/WinSW-x64.exe. Use --runtime-only for a standalone runtime.')
    const bytes = readFileSync(checked(file))
    verifyWrapper(bytes)
    writeFileSync(join(stage, 'DineHaloLab.exe'), bytes)
  } else console.warn('Runtime only: no trusted WinSW supplied. Service unavailable.')
  mkdirSync(join(stage, 'runtime'))
  const runtime = checked(process.execPath)
  if (!runtime.startsWith(join(root, '.tools') + sep)) throw Error('Activate the worktree Node runtime')
  copyFileSync(runtime, join(stage, 'runtime/node.exe'))
  tree(checked(join(root, 'apps/pos/dist')), join(stage, 'apps/pos/dist'))
  const dependencies = packages(stage)
  const xml = servicePreview(port, (path) => inspect(path, basename(stage)), !hash)
  writeFileSync(join(stage, 'DineHaloLab.xml'), xml)
  writeFileSync(
    join(stage, 'bundle.json'),
    JSON.stringify(
      {
        node: process.version,
        nodeSha256: digest(readFileSync(runtime)),
        winSW: hash ?? null,
        dependencies,
      },
      null,
      2,
    ),
  )
  if (probe) return probeBundle(stage, port)
  renameSync(stage, destination)
  console.log('Built', destination, dependencies.length, 'production packages including Store Core')
}

if (import.meta.main) await build(parseBundle(process.argv.slice(2)))
