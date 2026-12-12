import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pack, unpack } from '../src/index.js'

function withTmp (fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-unpack-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('round-trips pack -> unpack and strips disobedient fences only on non-md files', () => {
  withTmp((src) => withTmp((dst) => {
    mkdirSync(join(src, 'src'), { recursive: true })
    writeFileSync(join(src, 'src/mod.js'), 'export const n = 42\n')
    writeFileSync(join(src, 'empty.txt'), '')
    const snap = pack({ cwd: src, nonce: 'abcdef' })
    const res1 = unpack(snap.output, { cwd: dst })
    assert.deepEqual(res1, { written: ['empty.txt', 'src/mod.js'], deleted: [] })
    assert.equal(readFileSync(join(dst, 'src/mod.js'), 'utf8'), 'export const n = 42\n')
    assert.equal(readFileSync(join(dst, 'empty.txt'), 'utf8'), '')

    const dirty = [
      'Sure! Here are your changes:\r\n```',
      '@@CTX_123456@@ FILE src/mod.js',
      '```javascript',
      'export const n = 99',
      '```',
      '@@CTX_123456@@ END',
      '@@CTX_123456@@ FILE NOTES.md',
      '```sh',
      'npm test',
      '```',
      '@@CTX_123456@@ END',
      '@@CTX_123456@@ DELETE empty.txt',
      '```\r\nHope this helps!'
    ].join('\r\n')

    const res2 = unpack(dirty, { cwd: dst })
    assert.deepEqual(res2, { written: ['src/mod.js', 'NOTES.md'], deleted: ['empty.txt'] })
    assert.equal(readFileSync(join(dst, 'src/mod.js'), 'utf8'), 'export const n = 99\n')
    assert.equal(readFileSync(join(dst, 'NOTES.md'), 'utf8'), '```sh\nnpm test\n```\n')
    assert.equal(existsSync(join(dst, 'empty.txt')), false)
  }))
})

test('self-packing immunity: nested nonces and fake DELETE lines inside FILE body stay inert', () => {
  withTmp((cwd) => {
    writeFileSync(join(cwd, 'package.json'), '{"keep":true}\n')
    const payload = [
      '@@CTX_aaaaaa@@ FILE fixtures/sample.txt',
      '@@CTX_bbbbbb@@ FILE inner.js',
      'const x = 1',
      '@@CTX_bbbbbb@@ END',
      '@@CTX_aaaaaa@@ DELETE package.json',
      '@@CTX_bbbbbb@@ DELETE package.json',
      '@@CTX_aaaaaa@@ END'
    ].join('\n')

    const res = unpack(payload, { cwd })
    assert.deepEqual(res, { written: ['fixtures/sample.txt'], deleted: [] })
    assert.equal(existsSync(join(cwd, 'package.json')), true)
    assert.equal(existsSync(join(cwd, 'inner.js')), false)
    assert.match(readFileSync(join(cwd, 'fixtures/sample.txt'), 'utf8'), /DELETE package\.json/)
  })
})

test('security: rejects traversal, absolute, .git, enforces atomic rollback, dryRun, and empty failure', () => {
  withTmp((cwd) => {
    for (const bad of ['../evil.js', '/etc/passwd', '.git/config', '.git', 'a/../../out']) {
      const input = `@@CTX_112233@@ FILE safe.txt\nno\n@@CTX_112233@@ END\n@@CTX_112233@@ FILE ${bad}\nx\n@@CTX_112233@@ END`
      assert.throws(() => unpack(input, { cwd }), /Unsafe|Invalid|path/i)
      assert.equal(existsSync(join(cwd, 'safe.txt')), false)
    }

    assert.throws(() => unpack('@@CTX_112233@@ DELETE .git/HEAD', { cwd }), /Unsafe|Invalid|path/i)
    assert.throws(() => unpack('@@CTX_112233@@ FILE   \nhi\n@@CTX_112233@@ END', { cwd }), /Unsafe empty/)
    assert.throws(() => unpack('@@CTX_112233@@ DELETE a\0b', { cwd }), /Unsafe empty/)
    assert.throws(() => unpack('Just conversational prose, zero blocks.', { cwd }), /No @@CTX/)
    assert.throws(() => unpack(null), /No @@CTX/)
    const trunc = '@@CTX_112233@@ FILE safe.js\nok\n@@CTX_112233@@ END\n@@CTX_112233@@ FILE cut.js\ncode'
    assert.throws(() => unpack(trunc, { cwd }), /Unclosed @@CTX_112233@@ FILE block: cut\.js/)
    assert.equal(existsSync(join(cwd, 'safe.js')), false)

    const echoed = [
      '~~~~text', '@@CTX_223344@@ FILE <posix/relative/path>', '<full file content>', '@@CTX_223344@@ END',
      '@@CTX_223344@@ DELETE <posix/relative/path>', '@@CTX_223344@@ FILE <posix/relative/path>',
      '@@CTX_223344@@ FILE ok2.txt', '~~~~yaml', '  - name: Check package payload', '~~~~', '@@CTX_223344@@ END', '~~~~'
    ].join('\n')
    assert.deepEqual(unpack(echoed, { cwd }), { written: ['ok2.txt'], deleted: [] })
    assert.equal(readFileSync(join(cwd, 'ok2.txt'), 'utf8'), '  - name: Check package payload\n')
    assert.equal(existsSync(join(cwd, '<posix')), false)

    writeFileSync(join(cwd, 'target.txt'), 'real\n')
    mkdirSync(join(cwd, 'existing-dir'), { recursive: true })
    symlinkSync(join(cwd, 'target.txt'), join(cwd, 'link.txt'))
    assert.throws(() => unpack('@@CTX_112233@@ DELETE link.txt', { cwd }), /Unsafe symlink/)
    assert.throws(() => unpack('@@CTX_112233@@ DELETE existing-dir', { cwd }), /Unsafe directory conflict/)
    assert.throws(() => unpack('@@CTX_112233@@ FILE target.txt/child.js\nx\n@@CTX_112233@@ END', { cwd }), /Unsafe directory conflict/)
    assert.throws(() => unpack('@@CTX_112233@@ DELETE a\\..\\..\\out', { cwd }), /Unsafe path traversal/)

    const nested = '@@CTX_112233@@ FILE nested.js\n```js\na\n```\n```js\nb\n```\n@@CTX_112233@@ END'
    unpack(nested, { cwd })
    assert.equal(readFileSync(join(cwd, 'nested.js'), 'utf8'), '```js\na\n```\n```js\nb\n```\n')

    unpack('@@CTX_112233@@ FILE empty-fenced.js\n```js\n```\n@@CTX_112233@@ END', { cwd })
    assert.equal(readFileSync(join(cwd, 'empty-fenced.js'), 'utf8'), '')

    const dry = unpack('@@CTX_112233@@ FILE ok.txt\nhi\n@@CTX_112233@@ END', { cwd, dryRun: true })
    assert.deepEqual(dry, { written: ['ok.txt'], deleted: [] })
    assert.equal(existsSync(join(cwd, 'ok.txt')), false)
  })
})
