import { readFileSync, globSync } from 'node:fs'
import { posix } from 'node:path'
import ts from 'typescript'

const allowed = {
  'domain-primitives': [],
  pricing: ['domain-primitives'],
  contracts: ['domain-primitives', 'pricing'],
  pos: ['contracts', 'pricing', 'domain-primitives'],
  'cloud-core': ['contracts', 'pricing', 'domain-primitives'],
  'store-core': ['contracts', 'pricing', 'domain-primitives'],
}
const files = globSync(['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.ts'])
for (const raw of files) {
  const file = raw.replaceAll('\\', '/')
  const root = file.split('/').slice(0, 2).join('/')
  const name = root.split('/')[1]
  const deps = JSON.parse(readFileSync(root + '/package.json', 'utf8')).dependencies
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
  function check(spec) {
    const pure = file.includes('/domain/') || ['pricing', 'domain-primitives'].includes(name)
    if (spec.startsWith('.')) {
      const target = posix.join(posix.dirname(file), spec)
      if (!target.startsWith(root + '/src/')) return false
      if (file.includes('/domain/') && !target.startsWith(file.split('/domain/')[0] + '/domain/'))
        return false
      const mod = target.split('/modules/')[1]?.split('/')[0]
      return (
        !mod ||
        file.includes('/modules/' + mod + '/') ||
        target.endsWith('/modules/' + mod + '/index.ts')
      )
    }
    if (spec.startsWith('@dinehalo/'))
      return (
        allowed[name].includes(spec.slice('@dinehalo/'.length)) &&
        (!pure || spec === '@dinehalo/domain-primitives')
      )
    if (pure) return false
    if (name === 'contracts') return spec === 'typebox' || spec.startsWith('typebox/')
    if (spec.startsWith('node:')) return name === 'store-core' || name === 'cloud-core'
    const pkg = spec
      .split('/')
      .slice(0, spec.startsWith('@') ? 2 : 1)
      .join('/')
    return (
      Object.hasOwn(deps, pkg) &&
      !(name === 'pos' && ['better-sqlite3', 'kysely', 'fastify'].includes(pkg))
    )
  }
  function visit(node) {
    let dep
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) dep = node.moduleSpecifier
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(source) === 'require')
    )
      dep = node.arguments[0]
    if (ts.isImportTypeNode(node)) dep = node.argument.literal
    if (dep && (!ts.isStringLiteral(dep) || !check(dep.text))) {
      console.error(file, 'forbidden dependency', dep.getText(source))
      process.exitCode = 1
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
console.log('Checked', files.length, 'source files')
