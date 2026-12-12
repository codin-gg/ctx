import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const BIN = new URL('../bin/ctx.js', import.meta.url).pathname

function runCli (args, { cwd, input } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    input,
    encoding: 'utf8'
  })
}

function withTmp (fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-cli-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('CLI pack keeps stdout 100% pure wire format and logs summary to stderr', () => {
  withTmp((cwd) => {
    writeFileSync(join(cwd, 'app.js'), 'console.log(1)\n')
    const res = runCli(['--nonce', 'cafef0', '-m', 'Add tests'], { cwd })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /^# SNAPSHOT: /)
    assert.match(res.stdout, /@@CTX_cafef0@@ FILE app\.js\nconsole\.log\(1\)\n@@CTX_cafef0@@ END/)
    assert.match(res.stdout, /# TASK\nAdd tests\n$/)
    assert.ok(!res.stdout.includes('packed 1'))
    assert.match(res.stderr, /packed 1 files? \(@@CTX_cafef0@@\)/)
  })
})

test('CLI unpack applies stdin changes, supports --dry-run, and exits 1 on bad or empty input', () => {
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
    assert.equal(existsSync(join(cwd, 'src/new.js')), false)
    assert.equal(existsSync(join(cwd, 'old.txt')), true)

    const live = runCli(['unpack'], { cwd, input: payload })
    assert.equal(live.status, 0)
    assert.equal(live.stdout, '')
    assert.match(live.stderr, /\+ wrote src\/new\.js \(1 lines?\)/)
    assert.match(live.stderr, /- deleted old\.txt/)
    assert.equal(readFileSync(join(cwd, 'src/new.js'), 'utf8'), 'export default 1\n')
    assert.equal(existsSync(join(cwd, 'old.txt')), false)

    const empty = runCli(['unpack'], { cwd, input: 'nothing here' })
    assert.equal(empty.status, 1)

    const evil = runCli(['unpack'], { cwd, input: '@@CTX_dead01@@ DELETE ../outside' })
    assert.equal(evil.status, 1)
  })
})

test('CLI --help prints usage and exits 0', () => {
  const res = runCli(['--help'])
  assert.equal(res.status, 0)
  assert.match(res.stdout, /Usage: ctx/)
})
