import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fuzz, test, wrap } from 'yieldx'
import { diffUnpack, pack, unpack } from '../src/index.js'
import { createRng, PROSE_NOISE, SAFE_DIRS, SAFE_STEMS } from './prng.js'

const LOCK_POOL = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'Cargo.lock']

function * treeCases (seed, count) {
  const rng = createRng(seed)
  for (let id = 0; id < count; id++) {
    const collideHex = rng.hex6()
    const nextHex = rng.hex6() === collideHex ? 'abcdef' : rng.hex6()
    const includeLocks = rng.bool(0.35)
    const ignoreSnap = rng.bool(0.5)
    const files = new Map()
    const binaries = new Set()

    const nFiles = rng.int(2, 7)
    for (let k = 0; k < nFiles; k++) {
      const dir = rng.pick(SAFE_DIRS)
      const ext = rng.pick(['.js', '.md', '.yml', '.txt', '.snap'])
      const rel = (dir ? `${dir}/` : '') + `${rng.pick(SAFE_STEMS)}-${k}${ext}`
      if (rng.bool(0.15)) {
        binaries.add(rel)
        files.set(rel, Buffer.from([0x41, 0x00, id & 0xff]))
      } else {
        const body = rng.pick([
          '',
          '\n',
          `export const v = ${id} // no trailing newline`,
          '```js\nconst fenced = true\n```\n  - yaml: keep-indent\n',
          `Embedded tag:\n@@CTX_${collideHex}@@ END\nafter\n`
        ])
        files.set(rel, body)
      }
    }
    const lock = rng.pick(LOCK_POOL)
    files.set(lock, '{"lock":true}\n')

    yield {
      id,
      files,
      binaries,
      lock,
      includeLocks,
      ignore: ignoreSnap ? ['*.snap'] : [],
      seq: [collideHex, nextHex],
      crlf: rng.bool(0.5),
      prose: rng.pick(PROSE_NOISE)
    }
  }
}

export default async function * () {
  yield test`pack -> diffUnpack -> unpack round-trip property fuzz`(function * () {
    const cases = fuzz(treeCases(0x7777, 100), (c) => `repo tree #${c.id} (${c.files.size} files)`, (c, { src, dst }) => {
      for (const [rel, data] of c.files) {
        const full = join(src, rel)
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, data)
      }

      let idx = 0
      const packed = pack({
        cwd: src,
        includeLocks: c.includeLocks,
        ignore: c.ignore,
        nonce: () => c.seq[idx++] ?? '000001'
      })

      for (const bin of c.binaries) {
        const ignoredByGlob = c.ignore.length > 0 && bin.endsWith('.snap')
        assert.equal(packed.skippedBinary.includes(bin), !ignoredByGlob)
        assert.ok(!packed.files.includes(bin))
      }
      assert.equal(packed.files.includes(c.lock), c.includeLocks)

      let llmReply = `${c.prose}\n~~~~text\n${packed.output}~~~~\n${c.prose}\n`
      if (c.crlf) llmReply = llmReply.replace(/\n/g, '\r\n')

      if (packed.files.length === 0) {
        assert.throws(() => unpack(llmReply, { cwd: dst }), /No @@CTX/)
        return
      }

      const preview = diffUnpack(llmReply, { cwd: dst })
      assert.deepEqual(preview.written, packed.files)
      assert.ok(!preview.diff.includes('ctx-diff-'))
      for (const rel of packed.files) assert.equal(existsSync(join(dst, rel)), false)

      const applied = unpack(llmReply, { cwd: dst })
      assert.deepEqual(applied.written, packed.files)
      for (const rel of packed.files) {
        const orig = String(c.files.get(rel))
        const norm = orig === '' || orig.endsWith('\n') ? orig : `${orig}\n`
        assert.equal(readFileSync(join(dst, rel), 'utf8'), norm)
      }
    })

    yield * wrap(
      cases,
      () => ({
        src: mkdtempSync(join(tmpdir(), 'ctx-rt-src-')),
        dst: mkdtempSync(join(tmpdir(), 'ctx-rt-dst-'))
      }),
      ({ src, dst }) => {
        rmSync(src, { recursive: true, force: true })
        rmSync(dst, { recursive: true, force: true })
      }
    )
  })
}
