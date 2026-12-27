import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fuzz, test } from 'yieldx'
import { unpack } from '../src/index.js'
import { createRng } from './prng.js'

const BIN = new URL('../bin/ctx.js', import.meta.url).pathname

function * cliPermutations (seed, count) {
  const rng = createRng(seed)
  const badCases = [
    { args: ['-m'], input: '' },
    { args: ['-I'], input: '' },
    { args: ['--ignore'], input: '' },
    { args: ['--nonce'], input: '' },
    { args: ['--nonce', 'NOTHEX'], input: '' },
    { args: ['--nonce=123'], input: '' },
    { args: ['--bogus'], input: '' },
    { args: ['unpack', '--bogus'], input: '' },
    { args: ['unpack', '-q'], input: '' },
    { args: ['unpack', '--no-protocol'], input: '' },
    { args: ['unpack'], input: 'conversational text with no blocks' },
    { args: ['unpack'], input: '@@CTX_a1b2c3@@ DELETE ../escape.js' },
    { args: ['unpack', '--dry-run'], input: '@@CTX_a1b2c3@@ FILE truncated.js\noops' }
  ]

  for (let i = 0; i < badCases.length; i++) {
    yield { id: i, valid: false, ...badCases[i] }
  }

  for (let i = badCases.length; i < count; i++) {
    const args = []
    let protocol = true
    if (rng.bool(0.5)) args.push('pack')
    if (rng.bool(0.5)) args.push('-L')
    else if (rng.bool(0.5)) args.push('--include-locks')
    if (rng.bool(0.5)) {
      args.push(rng.bool(0.5) ? '-q' : '--no-protocol')
      protocol = false
    }
    if (rng.bool(0.6)) args.push(...(rng.bool(0.5) ? ['-I', '*.snap,dist'] : ['--ignore=*.snap']))
    if (rng.bool(0.6)) args.push(...(rng.bool(0.5) ? ['-m', `Task #${i}`] : [`--message=Task #${i}`]))
    if (rng.bool(0.6)) {
      const hex = rng.hex6()
      args.push(...(rng.bool(0.5) ? ['--nonce', hex] : [`--nonce=${hex}`]))
    }
    if (rng.bool(0.4)) args.push('src.js')
    yield { id: i, valid: true, protocol, args, input: '' }
  }
}

export default async function * () {
  const cwd = mkdtempSync(join(tmpdir(), 'ctx-fuzz-cli-'))
  writeFileSync(join(cwd, 'src.js'), 'export const x = 1\n')
  writeFileSync(join(cwd, 'skip.snap'), 'snap\n')
  writeFileSync(join(cwd, 'package-lock.json'), '{}\n')

  try {
    yield test`cli argv & stdout-purity fuzz`(function * () {
      yield * fuzz(cliPermutations(0x4242, 40), (c) => `cli #${c.id}: ctx ${c.args.join(' ')}`, (c) => {
        const res = spawnSync(process.execPath, [BIN, ...c.args], {
          cwd,
          input: c.input,
          encoding: 'utf8'
        })
        if (!c.valid) {
          assert.equal(res.status, 1)
          assert.equal(res.stdout, '')
          assert.match(res.stderr, /^ctx: /)
          return
        }
        assert.equal(res.status, 0, res.stderr)
        assert.match(res.stdout, /^# SNAPSHOT: /)
        assert.equal(res.stdout.includes('# OUTPUT PROTOCOL (STRICT)'), c.protocol)
        assert.ok(!res.stdout.includes('packed '))
        assert.match(res.stderr, /^packed \d+ files? \(@@CTX_[0-9a-f]{6}@@\)/)

        const dst = mkdtempSync(join(tmpdir(), 'ctx-fuzz-cli-dst-'))
        try {
          const applied = unpack(res.stdout, { cwd: dst })
          assert.ok(applied.written.includes('src.js'))
        } finally {
          rmSync(dst, { recursive: true, force: true })
        }
      })
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
