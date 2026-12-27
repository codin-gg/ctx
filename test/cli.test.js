import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const BIN = new URL('../bin/ctx.js', import.meta.url).pathname

function runCli (args, { cwd, input } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd, input, encoding: 'utf8' })
}

function withTmp (fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-cli-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('cli pack keeps stdout 100% pure wire format and logs summary to stderr', () => {
  withTmp((cwd) => {
    writeFileSync(join(cwd, 'app.js'), 'console.log(1)\n')
    const res = runCli(['--nonce', 'cafef0', '--message', 'Add tests'], { cwd })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /^# SNAPSHOT: /)
    assert.match(res.stdout, /@@CTX_cafef0@@ FILE app\.js\nconsole\.log\(1\)\n@@CTX_cafef0@@ END/)
    assert.match(res.stdout, /# TASK\nAdd tests\n$/)
    assert.ok(!res.stdout.includes('packed 1'))
    assert.match(res.stderr, /packed 1 files? \(@@CTX_cafef0@@\)/)
  })
})

test('cli unpack previews unified git diff on --dry-run, applies stdin changes, and exits 1 on errors', () => {
  withTmp((cwd) => {
    writeFileSync(join(cwd, 'old.txt'), 'bye\n')
    const payload = [
      '@@CTX_dead01@@ FILE src/new.js',
      'export default 1',
      '@@CTX_dead01@@ END',
      '@@CTX_dead01@@ DELETE old.txt'
    ].join('\n')

    const dry = runCli(['unpack', '--dry-run'], { cwd, input: payload })
    assert.equal(dry.status, 0)
    assert.equal(dry.stdout, '')
    assert.match(dry.stderr, /diff --git a\/src\/new\.js b\/src\/new\.js/)
    assert.match(dry.stderr, /diff --git a\/old\.txt b\/old\.txt/)
    assert.match(dry.stderr, /\[dry-run\] 1 to write, 1 to delete/)
    assert.equal(existsSync(join(cwd, 'src/new.js')), false)
    assert.equal(existsSync(join(cwd, 'old.txt')), true)

    const live = runCli(['unpack'], { cwd, input: payload })
    assert.equal(live.status, 0)
    assert.equal(live.stdout, '')
    assert.match(live.stderr, /\+ wrote src\/new\.js \(1 lines?\)/)
    assert.match(live.stderr, /- deleted old\.txt/)
    assert.equal(readFileSync(join(cwd, 'src/new.js'), 'utf8'), 'export default 1\n')
    assert.equal(existsSync(join(cwd, 'old.txt')), false)

    assert.equal(runCli(['unpack'], { cwd, input: 'nothing here' }).status, 1)
    assert.equal(runCli(['unpack'], { cwd, input: '@@CTX_dead01@@ DELETE ../outside' }).status, 1)
    assert.equal(runCli(['unpack'], { cwd, input: '@@CTX_dead01@@ FILE cut.js\nx' }).status, 1)
  })
})

test('cli --help prints usage including -I, -L, and -q/--no-protocol and exits 0', () => {
  const res = runCli(['--help'])
  assert.equal(res.status, 0)
  assert.match(res.stdout, /Usage: ctx/)
  assert.match(res.stdout, /--include-locks/)
  assert.match(res.stdout, /--ignore/)
  assert.match(res.stdout, /-q, --no-protocol/)
})

test('cli handles -L/--include-locks, -I/--ignore globs, binary skips, and option errors', () => {
  withTmp((cwd) => {
    mkdirSync(join(cwd, 'dist'), { recursive: true })
    for (const f of ['a.js', 'b.js', 'package-lock.json', 'x.snap', 'y.bak', 'dist/out.js']) {
      writeFileSync(join(cwd, f), '1\n')
    }
    writeFileSync(join(cwd, 'bin.dat'), Buffer.from([0x00, 0x01]))

    assert.ok(!runCli(['-m', 'msg'], { cwd }).stdout.includes('package-lock.json'))
    assert.ok(runCli(['a.js'], { cwd }).stdout.includes('FILE a.js'))
    assert.ok(runCli(['-L'], { cwd }).stdout.includes('package-lock.json'))
    assert.ok(runCli(['--include-locks'], { cwd }).stdout.includes('package-lock.json'))

    const q = runCli(['-q', '--nonce', 'cafef0', '-m', 'Audit only'], { cwd })
    assert.equal(q.status, 0)
    assert.ok(!q.stdout.includes('# OUTPUT PROTOCOL'))
    assert.match(q.stdout, /@@CTX_cafef0@@ FILE a\.js[\s\S]*# TASK\nAudit only\n$/)
    assert.ok(!runCli(['pack', '--no-protocol', 'a.js'], { cwd }).stdout.includes('# OUTPUT PROTOCOL'))

    const ig = runCli(['pack', '-I', 'dist,*.snap', '--ignore', '*.bak', '--ignore=b.js', '--message=Do', '--nonce=abcdef'], { cwd })
    assert.equal(ig.status, 0)
    assert.match(ig.stderr, /packed 1 file \(@@CTX_abcdef@@\), skipped 1 binary/)
    assert.match(ig.stdout, /FILE a\.js/)

    const payload = '@@CTX_abcdef@@ FILE empty.txt\n@@CTX_abcdef@@ END\n@@CTX_abcdef@@ FILE two.txt\n1\n2\n@@CTX_abcdef@@ END\n@@CTX_abcdef@@ FILE gone.txt\nx\n@@CTX_abcdef@@ END\n@@CTX_abcdef@@ DELETE gone.txt'
    const unpacked = runCli(['unpack'], { cwd, input: payload })
    assert.equal(unpacked.status, 0)
    assert.match(unpacked.stderr, /\+ wrote empty\.txt \(0 lines\)/)
    assert.match(unpacked.stderr, /\+ wrote two\.txt \(2 lines\)/)
    assert.match(unpacked.stderr, /- deleted gone\.txt/)

    for (const bad of [['-m'], ['-I'], ['--ignore'], ['--nonce'], ['--unknown'], ['unpack', '--unknown'], ['unpack', '-q'], ['unpack', '--no-protocol']]) {
      assert.equal(runCli(bad, { cwd }).status, 1)
    }
  })
})
