import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
  'bun.lock', 'bun.lockb', 'Cargo.lock', 'Gemfile.lock', 'composer.lock', 'poetry.lock', 'uv.lock'
])
const GLOB_TOKENS = { '**/': '(?:.+/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' }

function compileIgnores (patterns) {
  return patterns
    .flatMap((p) => String(p).split(','))
    .map((p) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter(Boolean)
    .map((pat) => {
      if (!/[*?]/.test(pat)) return (rel) => rel === pat || rel.startsWith(`${pat}/`)
      const body = pat.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (m) => GLOB_TOKENS[m] ?? `\\${m}`)
      const re = new RegExp(`^${body}$`)
      return pat.includes('/') ? (rel) => re.test(rel) : (rel) => re.test(basename(rel))
    })
}

function walkFallback (root, prefix = '') {
  const out = []
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...walkFallback(root, rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

function discoverFiles (root) {
  try {
    const raw = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return Array.from(new Set(raw.toString('utf8').split('\0').filter(Boolean)))
  } catch {
    return walkFallback(root)
  }
}

export function pack ({ cwd = process.cwd(), paths = [], ignore = [], includeLocks = false, protocol = true, task = '', nonce } = {}) {
  const root = resolve(cwd)
  const mint = typeof nonce === 'function' ? nonce : nonce === undefined ? () => randomBytes(3).toString('hex') : null
  if (!mint && (typeof nonce !== 'string' || !/^[0-9a-f]{6}$/.test(nonce))) {
    throw new Error(`Invalid nonce "${nonce}": expected 6 lowercase hex characters`)
  }
  const filters = paths
    .map((p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter((p) => p && p !== '.')
  const ignored = compileIgnores(ignore)

  const candidates = discoverFiles(root)
    .filter((rel) => filters.length === 0 || filters.some((f) => rel === f || rel.startsWith(`${f}/`)))
    .filter((rel) => (includeLocks || !LOCKFILES.has(basename(rel)) || filters.includes(rel)) && !ignored.some((fn) => fn(rel)))
    .sort()

  const files = []
  const skippedBinary = []
  const entries = []

  for (const rel of candidates) {
    const full = join(root, rel)
    try {
      if (!lstatSync(full).isFile()) continue
    } catch {
      continue
    }
    const buf = readFileSync(full)
    if (buf.includes(0)) {
      skippedBinary.push(rel)
      continue
    }
    files.push(rel)
    const text = buf.toString('utf8')
    entries.push({ rel, body: text.length === 0 || text.endsWith('\n') ? text : `${text}\n` })
  }

  let tag
  if (mint) {
    do { tag = `@@CTX_${mint()}@@` } while (entries.some((e) => e.body.includes(tag)))
  } else {
    tag = `@@CTX_${nonce}@@`
    const hit = entries.find((e) => e.body.includes(tag))
    if (hit) throw new Error(`Nonce collision: ${hit.rel} contains ${tag}`)
  }

  const manifest = files.map((f) => `# - ${f}`).join('\n')
  const sections = [
    [`# SNAPSHOT: ${basename(root)}`, `# FILES (${files.length}):`, ...(manifest ? [manifest] : [])].join('\n'),
    ...entries.map(({ rel, body }) => `${tag} FILE ${rel}\n${body}${tag} END`)
  ]
  if (protocol) {
    sections.push([
      '# OUTPUT PROTOCOL (STRICT)',
      'Wrap your entire reply in one outer ~~~~text fence. Emit ONLY created, modified, or deleted files (tags at column 0, no inner code fences):',
      '~~~~text',
      `${tag} FILE <posix/relative/path>`,
      '<full file content>',
      `${tag} END`,
      `${tag} DELETE <posix/relative/path>`,
      '~~~~'
    ].join('\n'))
  }
  if (task && task.trim()) sections.push(`# TASK\n${task.trim()}`)

  return { output: `${sections.join('\n\n')}\n`, files, skippedBinary, tag }
}
