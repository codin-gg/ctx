import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function validatePath (rawPath, root) {
  if (!rawPath || rawPath.includes('\0')) {
    throw new Error('Unsafe empty or null-byte path')
  }
  if (isAbsolute(rawPath) || /^[a-zA-Z]:/.test(rawPath) || rawPath.startsWith('\\')) {
    throw new Error(`Unsafe absolute path: ${rawPath}`)
  }
  const rel = relative(root, resolve(root, rawPath))
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Unsafe path traversal: ${rawPath}`)
  }
  const posixRel = rel.split(sep).join('/')
  if (posixRel === '.git' || posixRel.startsWith('.git/') || posixRel.split('/').includes('.git')) {
    throw new Error(`Unsafe .git path: ${rawPath}`)
  }
  const realRoot = realpathSync(root)
  let probe = root
  for (const part of posixRel.split('/')) {
    probe = join(probe, part)
    let st
    try {
      st = lstatSync(probe)
    } catch {
      break
    }
    if (st.isSymbolicLink()) throw new Error(`Unsafe symlink target: ${rawPath}`)
  }
  if (existsSync(probe)) {
    const realRel = relative(realRoot, realpathSync(probe))
    if (realRel.startsWith('..') || isAbsolute(realRel)) {
      throw new Error(`Unsafe path outside root: ${rawPath}`)
    }
  }
  return posixRel
}

function peelFence (body, relPath) {
  if (relPath.toLowerCase().endsWith('.md')) return body
  const match = /^```[^\n]*\n([\s\S]*?)```[ \t]*\n$/.exec(body)
  if (!match) return body
  const inner = match[1]
  if (/^```[ \t]*$/m.test(inner)) return body
  return inner === '' || inner.endsWith('\n') ? inner : `${inner}\n`
}

export function unpack (input, { cwd = process.cwd(), dryRun = false } = {}) {
  const root = resolve(cwd)
  const lines = String(input ?? '').replace(/\r\n/g, '\n').split('\n')
  const ops = []

  for (let i = 0; i < lines.length; i++) {
    const fileMatch = /^@@CTX_([0-9a-f]{6})@@ FILE ([^\n]*)$/.exec(lines[i])
    if (fileMatch) {
      const [, nonce, rawPath] = fileMatch
      const endRe = new RegExp(`^@@CTX_${nonce}@@ END[ \\t]*$`)
      let endIdx = -1
      for (let j = i + 1; j < lines.length; j++) {
        if (endRe.test(lines[j])) {
          endIdx = j
          break
        }
      }
      if (endIdx !== -1) {
        const relPath = validatePath(rawPath.trim(), root)
        const slice = lines.slice(i + 1, endIdx)
        const rawBody = slice.length === 0 ? '' : `${slice.join('\n')}\n`
        ops.push({ type: 'write', relPath, content: peelFence(rawBody, relPath) })
        i = endIdx
        continue
      }
    }
    const delMatch = /^@@CTX_([0-9a-f]{6})@@ DELETE ([^\n]*)$/.exec(lines[i])
    if (delMatch) {
      ops.push({ type: 'delete', relPath: validatePath(delMatch[2].trim(), root) })
    }
  }

  if (ops.length === 0) {
    throw new Error('No @@CTX_<hex>@@ operations found in input')
  }

  const written = []
  const deleted = []
  for (const op of ops) {
    if (op.type === 'write') {
      if (!dryRun) {
        const dest = join(root, op.relPath)
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, op.content, 'utf8')
      }
      written.push(op.relPath)
    } else {
      if (!dryRun) rmSync(join(root, op.relPath), { force: true })
      deleted.push(op.relPath)
    }
  }

  return { written, deleted }
}
