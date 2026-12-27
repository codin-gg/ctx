#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { diffUnpack, pack, unpack } from '../src/index.js'

const HELP = `Usage: ctx [pack] [paths...] [-I|--ignore <pattern>] [-L|--include-locks] [-q|--no-protocol] [-m|--message "<task>"] [--nonce <6hex>]
       ctx unpack [--dry-run]
       ctx -h | --help

Commands:
  pack     Pack Git-aware snapshot + strict output contract to stdout (default)
  unpack   Validate and apply @@CTX_<hex>@@ blocks from stdin onto disk

Options:
  -I, --ignore <pattern>   Exclude path, prefix, or glob (repeatable, comma-separated)
  -L, --include-locks      Include lockfiles excluded by default
  -q, --no-protocol        Omit # OUTPUT PROTOCOL (STRICT) section for read-only queries
  -m, --message <task>     Append # TASK instructions to snapshot
      --nonce <6hex>       Use deterministic 6-char lowercase hex nonce
      --dry-run            Preview unified Git diff on stderr without modifying disk
`

async function readStdin () {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

function countLines (text) {
  return text === '' ? 0 : text.replace(/\n$/, '').split('\n').length
}

async function main (argv) {
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(HELP)
    return
  }

  if (argv[0] === 'unpack') {
    const rest = argv.slice(1)
    const dryRun = rest.includes('--dry-run')
    const unknown = rest.find((a) => a !== '--dry-run')
    if (unknown) throw new Error(`Unknown option for unpack: ${unknown}`)
    const input = await readStdin()
    const cwd = process.cwd()
    if (dryRun) {
      const { written, deleted, diff } = diffUnpack(input, { cwd, color: Boolean(process.stderr.isTTY) })
      process.stderr.write(diff)
      process.stderr.write(`[dry-run] ${written.length} to write, ${deleted.length} to delete\n`)
      return
    }
    const { written, deleted } = unpack(input, { cwd })
    for (const rel of written) {
      const full = join(cwd, rel)
      const n = existsSync(full) ? countLines(readFileSync(full, 'utf8')) : 0
      process.stderr.write(`+ wrote ${rel} (${n} line${n === 1 ? '' : 's'})\n`)
    }
    for (const rel of deleted) process.stderr.write(`- deleted ${rel}\n`)
    return
  }

  const args = argv[0] === 'pack' ? argv.slice(1) : argv.slice()
  const paths = []
  const ignore = []
  let includeLocks = false
  let protocol = true
  let task = ''
  let nonce
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '-m' || a === '--message') {
      if (i + 1 >= args.length) throw new Error(`Missing value for ${a}`)
      task = args[++i]
    } else if (a.startsWith('--message=')) {
      task = a.slice('--message='.length)
    } else if (a === '-I' || a === '--ignore') {
      if (i + 1 >= args.length) throw new Error(`Missing value for ${a}`)
      ignore.push(args[++i])
    } else if (a.startsWith('--ignore=')) {
      ignore.push(a.slice('--ignore='.length))
    } else if (a === '-L' || a === '--include-locks') {
      includeLocks = true
    } else if (a === '-q' || a === '--no-protocol') {
      protocol = false
    } else if (a === '--nonce') {
      if (i + 1 >= args.length) throw new Error('Missing value for --nonce')
      nonce = args[++i]
    } else if (a.startsWith('--nonce=')) {
      nonce = a.slice('--nonce='.length)
    } else if (a.startsWith('-')) {
      throw new Error(`Unknown option: ${a}`)
    } else {
      paths.push(a)
    }
  }

  const res = pack({ cwd: process.cwd(), paths, ignore, includeLocks, protocol, task, nonce })
  process.stdout.write(res.output)
  const skip = res.skippedBinary.length ? `, skipped ${res.skippedBinary.length} binary` : ''
  process.stderr.write(`packed ${res.files.length} file${res.files.length === 1 ? '' : 's'} (${res.tag})${skip}\n`)
}

main(process.argv.slice(2)).catch((err) => {
  process.stderr.write(`ctx: ${err.message}\n`)
  process.exitCode = 1
})
