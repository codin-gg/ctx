import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fuzz, test } from 'yieldx'
import { parseOps } from '../src/unpack.js'
import { unpack } from '../src/index.js'
import { createRng, EVIL_PATHS, PROSE_NOISE, SAFE_DIRS, SAFE_EXTS, SAFE_STEMS } from './prng.js'

function makeSafePath (rng) {
  const dir = rng.pick(SAFE_DIRS)
  const name = `${rng.pick(SAFE_STEMS)}-${rng.int(0, 99)}${rng.pick(SAFE_EXTS)}`
  return dir ? `${dir}/${name}` : name
}

function * traversalStream (seed, count) {
  const rng = createRng(seed)
  for (let id = 0; id < count; id++) {
    const nonce = rng.hex6()
    const injectEvil = rng.bool(0.65)
    const target = injectEvil ? rng.pick(EVIL_PATHS) : makeSafePath(rng)
    const op = rng.bool(0.7)
      ? `@@CTX_${nonce}@@ FILE ${target}\npayload-${id}\n@@CTX_${nonce}@@ END`
      : `@@CTX_${nonce}@@ DELETE ${target}`
    const pre = `@@CTX_${nonce}@@ FILE ok-${id}.js\nconst ok = 1\n@@CTX_${nonce}@@ END`
    yield { id, injectEvil, target, stream: `${pre}\n${op}\n` }
  }
}

function * framingStream (seed, count) {
  const rng = createRng(seed)
  for (let id = 0; id < count; id++) {
    const nonce = rng.hex6()
    let innerNonce = rng.hex6()
    if (innerNonce === nonce) innerNonce = 'ffffff'
    const relPath = makeSafePath(rng)
    const isMd = relPath.endsWith('.md')
    const core = [
      `line-${id}`,
      `@@CTX_${innerNonce}@@ FILE decoy.js`,
      'decoy()',
      `@@CTX_${innerNonce}@@ END`,
      `@@CTX_${nonce}@@ DELETE package.json`,
      `@@CTX_${innerNonce}@@ DELETE README.md`
    ].join('\n') + '\n'

    const fence = rng.pick(['', '```js', '~~~~yaml'])
    const close = fence.startsWith('`') ? '```' : '~~~~'
    const framedBody = fence ? `${fence}\n${core}${close}\n` : core
    const expected = (!isMd && fence) ? core : framedBody
    const eol = rng.bool(0.5) ? '\r\n' : '\n'
    const lines = [
      rng.pick(PROSE_NOISE),
      '~~~~text',
      `@@CTX_${nonce}@@ FILE <posix/relative/path>`,
      `@@CTX_${nonce}@@ DELETE <posix/relative/path>`,
      `@@CTX_${nonce}@@ FILE ${relPath}`,
      ...framedBody.slice(0, -1).split('\n'),
      `@@CTX_${nonce}@@ END`,
      '~~~~',
      rng.pick(PROSE_NOISE)
    ]
    yield { id, relPath, expected, raw: lines.join(eol) }
  }
}

function * truncationStream (seed, count) {
  const rng = createRng(seed)
  for (let id = 0; id < count; id++) {
    const nonce = rng.hex6()
    const blocks = []
    for (let k = 0; k < rng.int(1, 4); k++) {
      blocks.push(`@@CTX_${nonce}@@ FILE pre-${k}.js\nexport const k = ${k}\n@@CTX_${nonce}@@ END`)
    }
    blocks.push(`@@CTX_${nonce}@@ FILE cut-${id}.js\nconst partial = true`)
    yield { id, raw: blocks.join('\n') }
  }
}

export default async function * () {
  const root = mkdtempSync(join(tmpdir(), 'ctx-fuzz-parse-'))
  writeFileSync(join(root, 'outside.txt'), 'secret')
  mkdirSync(join(root, 'dir-conflict'), { recursive: true })
  symlinkSync(join(root, 'outside.txt'), join(root, 'link'))
  try {
    yield test`parseOps path-traversal & boundary invariants`(function * () {
      yield * fuzz(traversalStream(0xC0D1, 1000), (c) => `traversal #${c.id} (${JSON.stringify(c.target)})`, (c) => {
        if (c.injectEvil) {
          assert.throws(() => parseOps(c.stream, root), /Unsafe/)
        } else {
          const ops = parseOps(c.stream, root)
          for (const op of ops) {
            assert.ok(!op.relPath.startsWith('/') && !op.relPath.startsWith('..'))
            assert.ok(!op.relPath.split('/').includes('.git'))
            assert.ok(resolve(root, op.relPath).startsWith(`${root}/`))
          }
        }
      })
    })

    yield test`parseOps nested-nonce, placeholder & disobedient-fence recovery`(function * () {
      yield * fuzz(framingStream(0xBEEF, 1000), (c) => `framing #${c.id} (${c.relPath})`, (c) => {
        const ops = parseOps(c.raw, root)
        assert.deepEqual(ops, [{ type: 'write', relPath: c.relPath, content: c.expected }])
      })
    })

    yield test`unpack atomic rollback on truncated streams`(function * () {
      const emptyDir = mkdtempSync(join(root, 'trunc-'))
      yield * fuzz(truncationStream(0xFACE, 200), (c) => `truncation #${c.id}`, (c) => {
        assert.throws(() => unpack(c.raw, { cwd: emptyDir }), /Unclosed @@CTX_/)
        assert.deepEqual(readdirSync(emptyDir), [])
        assert.equal(existsSync(join(emptyDir, 'pre-0.js')), false)
      })
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
