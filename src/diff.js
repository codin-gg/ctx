import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseOps } from './unpack.js'

/* eslint-disable no-control-regex */
const DIFF_RE = /^((?:\x1b\[[0-9;]*m)*)diff --git .*?((?:\x1b\[[0-9;]*m)*)$/
const OLD_RE = /^((?:\x1b\[[0-9;]*m)*)--- (?!\/dev\/null).*?((?:\x1b\[[0-9;]*m)*)$/
const NEW_RE = /^((?:\x1b\[[0-9;]*m)*)\+\+\+ (?!\/dev\/null).*?((?:\x1b\[[0-9;]*m)*)$/
const HUNK_RE = /^(?:\x1b\[[0-9;]*m)*@@ /
/* eslint-enable no-control-regex */

function rewriteHeaders (raw, relPath) {
  const lines = raw.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (HUNK_RE.test(lines[i])) break
    lines[i] = lines[i]
      .replace(DIFF_RE, (_, a, b) => `${a}diff --git a/${relPath} b/${relPath}${b}`)
      .replace(OLD_RE, (_, a, b) => `${a}--- a/${relPath}${b}`)
      .replace(NEW_RE, (_, a, b) => `${a}+++ b/${relPath}${b}`)
  }
  return lines.join('\n')
}

function gitDiff (oldTarget, newTarget, relPath, color) {
  const flag = color ? '--color=always' : '--no-color'
  const res = spawnSync('git', ['diff', '--no-index', flag, '--', oldTarget, newTarget], {
    encoding: 'utf8'
  })
  return rewriteHeaders(res.stdout, relPath)
}

export function diffUnpack (input, { cwd = process.cwd(), color = false } = {}) {
  const root = resolve(cwd)
  const ops = parseOps(input, root)
  const written = []
  const deleted = []
  const chunks = []
  const tmp = mkdtempSync(join(tmpdir(), 'ctx-diff-'))

  try {
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]
      const dest = join(root, op.relPath)
      if (op.type === 'write') {
        written.push(op.relPath)
        const exists = existsSync(dest)
        if (exists && readFileSync(dest, 'utf8') === op.content) {
          chunks.push(`[dry-run] = unchanged ${op.relPath}\n`)
          continue
        }
        const staged = join(tmp, String(i))
        writeFileSync(staged, op.content, 'utf8')
        chunks.push(gitDiff(exists ? dest : '/dev/null', staged, op.relPath, color))
      } else {
        deleted.push(op.relPath)
        if (!existsSync(dest)) {
          chunks.push(`[dry-run] - delete ${op.relPath} (already absent)\n`)
        } else {
          chunks.push(gitDiff(dest, '/dev/null', op.relPath, color))
        }
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }

  return { written, deleted, diff: chunks.join('') }
}
