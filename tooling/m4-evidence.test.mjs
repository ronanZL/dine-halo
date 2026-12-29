import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'

const docs = new URL('../docs/development/', import.meta.url)
const read = (name) => readFileSync(new URL(name, docs), 'utf8')
const expected = Object.entries({ E: 4, T: 12, H: 6, B: 23, C: 21, D: 14, F: 10 })
  .flatMap(([group, count]) =>
    Array.from({ length: count }, (_, i) => group + String(i + 1).padStart(2, '0')),
  )
  .sort()

for (const file of ['../specs/m4-acceptance.md', 'm4-walkthrough.md', 'm4-coverage.md']) {
  test(file + ' lists each M4 scenario once', () => {
    const ids = [...read(file).matchAll(/^\| ([A-Z]\d\d) /gm)].map((m) => m[1])
    assert.deepEqual(ids.sort(), expected)
  })
}

test('M4 evidence references resolve to test files', () => {
  const source = read('m4-coverage.md')
  const refs = new Map([...source.matchAll(/^\[([^\]]+)\]: (.+)$/gm)].map((m) => [m[1], m[2].trim()]))
  for (const row of source.split(/\r?\n/).filter((line) => /^\| [A-Z]\d\d /.test(line))) {
    const [, id, links] = row.split('|')
    const keys = [...links.matchAll(/\[([^\]]+)\]\[\]/g)]
    assert.ok(keys.length, 'Missing evidence for ' + id)
    for (const [, key] of keys) {
      const path = refs.get(key)
      assert.ok(path, 'Undefined reference ' + key + ' for ' + id)
      assert.match(path, /(?:\.(?:test|spec)\.ts|\/m4-recovery\.mjs)$/)
      assert.ok(statSync(new URL(path, docs)).isFile(), path)
    }
  }
})
