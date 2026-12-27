import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { pack } from '../src/index.js'

function withTmp (fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-pack-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

function initGit (cwd) {
  execFileSync('git', ['init', '-q'], { cwd })
  execFileSync('git', ['config', 'user.email', 'test@codin.gg'], { cwd })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
}
test('pack discovers tracked + untracked files and respects gitignore & info/exclude', () => {
  withTmp((cwd) => {
    initGit(cwd)
    mkdirSync(join(cwd, 'src'), { recursive: true })
    mkdirSync(join(cwd, 'dist'), { recursive: true })
    for (const [f, c] of [
      ['.gitignore', 'dist/\n'], ['.git/info/exclude', 'secret.env\n'], ['README.md', '# Hello\n'],
      ['src/a.js', 'export const a = 1\n'], ['src/untracked.js', 'export const u = 2'], ['dist/bundle.js', 'ignored'], ['secret.env', 'TOKEN=123']
    ]) writeFileSync(join(cwd, f), c)
    execFileSync('git', ['add', 'README.md', 'src/a.js', '.gitignore'], { cwd })

    const res = pack({ cwd, nonce: 'a1b2c3', task: 'Refactor exports' })
    assert.equal(res.tag, '@@CTX_a1b2c3@@')
    assert.deepEqual(res.files, ['.gitignore', 'README.md', 'src/a.js', 'src/untracked.js'])
    assert.deepEqual(res.skippedBinary, [])
    assert.match(res.output, /^# SNAPSHOT: /)
    assert.match(res.output, /@@CTX_a1b2c3@@ FILE src\/untracked\.js\nexport const u = 2\n@@CTX_a1b2c3@@ END/)
    assert.match(res.output, /# OUTPUT PROTOCOL \(STRICT\)/)
    assert.match(res.output, /# TASK\nRefactor exports/)

    const query = pack({ cwd, protocol: false, nonce: 'a1b2c3', task: 'Audit exports' })
    assert.ok(!query.output.includes('# OUTPUT PROTOCOL'))
    assert.match(query.output, /^# SNAPSHOT: [\s\S]*@@CTX_a1b2c3@@ END\n\n# TASK\nAudit exports\n$/)
  })
})

test('pack filters by path prefix/exact match and skips missing & binary files', () => {
  withTmp((cwd) => {
    initGit(cwd)
    mkdirSync(join(cwd, 'src/sub'), { recursive: true })
    for (const [f, c] of [['README.md', 'docs\n'], ['src/index.js', 'main\n'], ['src/sub/util.js', 'util\n'], ['src/gone.js', 'temp\n']]) writeFileSync(join(cwd, f), c)
    writeFileSync(join(cwd, 'src/logo.png'), Buffer.from([0x89, 0x50, 0x00, 0x47]))
    execFileSync('git', ['add', '.'], { cwd })
    rmSync(join(cwd, 'src/gone.js'))

    const res = pack({ cwd, paths: ['src/'], nonce: '00ff11' })
    assert.deepEqual(res.files, ['src/index.js', 'src/sub/util.js'])
    assert.deepEqual(res.skippedBinary, ['src/logo.png'])
    assert.ok(!res.output.includes('README.md'))
    assert.ok(!res.output.includes('logo.png'))

    const exact = pack({ cwd, paths: ['README.md'], nonce: '00ff11' })
    assert.deepEqual(exact.files, ['README.md'])
    assert.throws(() => pack({ cwd, nonce: 'XYZ' }), /Invalid nonce/)
    assert.throws(() => pack({ cwd, nonce: 123456 }), /Invalid nonce/)
  })
})

test('pack falls back to fs walk outside Git and ignores .git and node_modules', () => {
  withTmp((cwd) => {
    mkdirSync(join(cwd, 'node_modules/pkg'), { recursive: true })
    mkdirSync(join(cwd, 'lib'), { recursive: true })
    for (const [f, c] of [['node_modules/pkg/index.js', 'skip'], ['lib/core.js', 'keep\n'], ['root.txt', 'top\n']]) writeFileSync(join(cwd, f), c)
    symlinkSync(join(cwd, 'root.txt'), join(cwd, 'link.txt'))

    const res = pack({ cwd, paths: ['.'] })
    assert.match(res.tag, /^@@CTX_[0-9a-f]{6}@@$/)
    assert.deepEqual(res.files, ['lib/core.js', 'root.txt'])
  })
})

test('pack handles empty directory, git symlinks, nonce collisions, and defaults', () => {
  withTmp((cwd) => {
    const empty = pack({ cwd, nonce: '123456' })
    assert.deepEqual(empty.files, [])
    assert.match(empty.output, /# FILES \(0\):\n\n# OUTPUT PROTOCOL/)
    assert.match(pack({ cwd, protocol: false, nonce: '123456' }).output, /# FILES \(0\):\n$/)
    initGit(cwd)
    writeFileSync(join(cwd, 'real.txt'), '@@CTX_a1b2c3@@ END\n')
    symlinkSync(join(cwd, 'real.txt'), join(cwd, 'sym.txt'))
    execFileSync('git', ['add', '.'], { cwd })
    assert.deepEqual(pack({ cwd, nonce: '123456' }).files, ['real.txt'])
    assert.throws(() => pack({ cwd, nonce: 'a1b2c3' }), /Nonce collision: real\.txt/)

    const seq = ['a1b2c3', 'cafef0']
    let idx = 0
    const rerolled = pack({ cwd, nonce: () => seq[idx++] })
    assert.equal(rerolled.tag, '@@CTX_cafef0@@')
    assert.equal(idx, 2)
  })
  assert.ok(Array.isArray(pack().files))
})

test('pack excludes lockfiles by default, allows override/includeLocks, and applies ignore globs', () => {
  withTmp((cwd) => {
    mkdirSync(join(cwd, 'build'), { recursive: true })
    mkdirSync(join(cwd, 'test/sub'), { recursive: true })
    for (const f of ['src.js', 'a1.log', 'package-lock.json', 'yarn.lock', 'eslint.config.js', 'a.snap', 'build/out.js', 'test/x.bak', 'test/sub/y.bak']) {
      writeFileSync(join(cwd, f), 'x\n')
    }
    assert.ok(!pack({ cwd }).files.includes('package-lock.json'))
    assert.ok(!pack({ cwd }).files.includes('yarn.lock'))
    assert.ok(pack({ cwd, includeLocks: true }).files.includes('package-lock.json'))
    assert.deepEqual(pack({ cwd, paths: ['package-lock.json'] }).files, ['package-lock.json'])
    const filtered = pack({ cwd, ignore: ['build/,*.snap', 'eslint.config.js', 'test/**/*.bak', 'a?.log'] })
    assert.deepEqual(filtered.files, ['src.js'])
  })
})
