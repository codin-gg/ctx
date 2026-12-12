import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function validatePath (rawPath, root) {
  if (!rawPath || rawPath.includes('\0')) {
    throw new Error('Unsafe empty or null-byte path')
  }
  if (isAbsolute(rawPath) || /^[a-zA-Z]:/.test(rawPath) || rawPath.startsWith('\\')) {
    throw new Error(`Unsafe absolute path: ${rawPath}`)
  }
  const clean = rawPath.replace(/\\/g, '/')
  const rel = relative(root, resolve(root, clean))
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Unsafe path traversal: ${rawPath}`)
  }
  const posixRel = rel.split(sep).join('/')
  const parts = posixRel.split('/')
  if (parts.includes('.git')) {
    throw new Error(`Unsafe .git path: ${rawPath}`)
  }
  let probe = root
  for (let i = 0; i < parts.length; i++) {
    probe = join(probe, parts[i])
    let st
    try {
      st = lstatSync(probe)
    } catch {
      break
    }
    if (st.isSymbolicLink()) throw new Error(`Unsafe symlink target: ${rawPath}`)
    if (i === parts.length - 1 ? st.isDirectory() : !st.isDirectory()) {
      throw new Error(`Unsafe directory conflict: ${rawPath}`)
    }
  }
  return posixRel
}

function peelFence (body, relPath) {
  if (relPath.toLowerCase().endsWith('.md')) return body
  const match = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\1[ \t]*\n$/.exec(body)
  if (!match) return body
  const [, fence, inner] = match
  if (new RegExp(`^${fence}[ \\t]*$`, 'm').test(inner)) return body
  return inner
}

export function parseOps (input, root) {
  const lines = String(input ?? '').replace(/\r\n/g, '\n').split('\n')
  const ops = []

  for (let i = 0; i < lines.length; i++) {
    const fileMatch = /^@@CTX_([0-9a-f]{6})@@ FILE ([^\n]*)$/.exec(lines[i])
    if (fileMatch) {
      const [, nonce, rawPath] = fileMatch
      const trimmed = rawPath.trim()
      if (trimmed === '<posix/relative/path>') continue
      const endRe = new RegExp(`^@@CTX_${nonce}@@ END[ \\t]*$`)
      let endIdx = -1
      for (let j = i + 1; j < lines.length; j++) {
        if (endRe.test(lines[j])) {
          endIdx = j
          break
        }
      }
      if (endIdx === -1) {
        throw new Error(`Unclosed @@CTX_${nonce}@@ FILE block: ${trimmed}`)
      }
      const relPath = validatePath(trimmed, root)
      const slice = lines.slice(i + 1, endIdx)
      const rawBody = slice.length === 0 ? '' : `${slice.join('\n')}\n`
      ops.push({ type: 'write', relPath, content: peelFence(rawBody, relPath) })
      i = endIdx
      continue
    }
    const delMatch = /^@@CTX_([0-9a-f]{6})@@ DELETE ([^\n]*)$/.exec(lines[i])
    if (delMatch) {
      const trimmed = delMatch[2].trim()
      if (trimmed === '<posix/relative/path>') continue
      ops.push({ type: 'delete', relPath: validatePath(trimmed, root) })
    }
  }

  if (ops.length === 0) {
    throw new Error('No @@CTX_<hex>@@ operations found in input')
  }
  return ops
}

export function unpack (input, { cwd = process.cwd(), dryRun = false } = {}) {
  const root = resolve(cwd)
  const ops = parseOps(input, root)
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
