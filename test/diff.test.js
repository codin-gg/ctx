import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diffUnpack } from '../src/index.js'

function withTmp (fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-diff-test-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('diffUnpack renders unified git diffs for create, modify, unchanged, and delete without mutating disk', () => {
  withTmp((cwd) => {
    writeFileSync(join(cwd, 'mod.js'), 'const a = 1\n')
    writeFileSync(join(cwd, 'same.txt'), 'keep\n')
    writeFileSync(join(cwd, 'remove.txt'), 'bye\n')

    const payload = [
      '@@CTX_abcdef@@ FILE src/new.js',
      'export const x = 2',
      '@@CTX_abcdef@@ END',
      '@@CTX_abcdef@@ FILE empty.txt',
      '@@CTX_abcdef@@ END',
      '@@CTX_abcdef@@ FILE mod.js',
      'const a = 99',
      '@@CTX_abcdef@@ END',
      '@@CTX_abcdef@@ FILE same.txt',
      'keep',
      '@@CTX_abcdef@@ END',
      '@@CTX_abcdef@@ DELETE remove.txt',
      '@@CTX_abcdef@@ DELETE absent.txt'
    ].join('\n')

    const res = diffUnpack(payload, { cwd })
    assert.deepEqual(res.written, ['src/new.js', 'empty.txt', 'mod.js', 'same.txt'])
    assert.deepEqual(res.deleted, ['remove.txt', 'absent.txt'])

    assert.match(res.diff, /^diff --git a\/src\/new\.js b\/src\/new\.js$/m)
    assert.match(res.diff, /^--- \/dev\/null\n\+\+\+ b\/src\/new\.js$/m)
    assert.match(res.diff, /^\+export const x = 2$/m)
    assert.match(res.diff, /^diff --git a\/empty\.txt b\/empty\.txt\nnew file mode/m)
    assert.match(res.diff, /^diff --git a\/mod\.js b\/mod\.js[\s\S]*?--- a\/mod\.js\n\+\+\+ b\/mod\.js/m)
    assert.match(res.diff, /^-const a = 1\n\+const a = 99$/m)
    assert.match(res.diff, /^\[dry-run\] = unchanged same\.txt$/m)
    assert.match(res.diff, /^diff --git a\/remove\.txt b\/remove\.txt[\s\S]*?--- a\/remove\.txt\n\+\+\+ \/dev\/null/m)
    assert.match(res.diff, /^\[dry-run\] - delete absent\.txt \(already absent\)$/m)
    assert.ok(!res.diff.includes('ctx-diff-'))

    assert.equal(existsSync(join(cwd, 'src/new.js')), false)
    assert.equal(readFileSync(join(cwd, 'mod.js'), 'utf8'), 'const a = 1\n')
    assert.equal(existsSync(join(cwd, 'remove.txt')), true)

    const colored = diffUnpack('@@CTX_abcdef@@ FILE mod.js\nconst a = 2\n@@CTX_abcdef@@ END', { cwd, color: true })
    assert.ok(colored.diff.includes('\x1b['))
    assert.ok(colored.diff.includes('diff --git a/mod.js b/mod.js'))
  })
  assert.throws(() => diffUnpack('no blocks'))
})
