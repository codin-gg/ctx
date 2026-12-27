# `@codin-gg/ctx`
[![ci](https://img.shields.io/github/actions/workflow/status/codin-gg/ctx/ci.yml?style=flat-square&label=ci)](https://github.com/codin-gg/ctx/actions/workflows/ci.yml)
[![cd](https://img.shields.io/github/actions/workflow/status/codin-gg/ctx/cd.yml?style=flat-square&label=cd)](https://github.com/codin-gg/ctx/actions/workflows/cd.yml)
[![dependencies](https://img.shields.io/badge/dependencies-0-blue.svg?style=flat-square&colorB=44CC11)](package.json)
[![linter](https://img.shields.io/badge/style-neostandard-brightgreen.svg?style=flat-square)](https://github.com/neostandard/neostandard)
[![coverage](https://img.shields.io/coverallsCoverage/github/codin-gg/ctx?branch=main&style=flat-square)](https://coveralls.io/github/codin-gg/ctx?branch=main)
[![node](https://img.shields.io/badge/node-18%2B-blue.svg?style=flat-square)](https://nodejs.org/docs/latest-v18.x/api)
[![version](https://img.shields.io/npm/v/%40codin-gg%2Fctx.svg?style=flat-square&colorB=007EC6)](https://www.npmjs.com/package/@codin-gg/ctx)
[![license](https://img.shields.io/badge/license-0BSD-blue.svg?style=flat-square&colorB=007EC6)](https://spdx.org/licenses/0BSD)

Deterministic, zero-dependency, nonce-framed repository packer and safe LLM response unpacker for clipboard workflows.

Move entire Git working trees—or targeted subsets—between your local disk and browser LLMs (Gemini Web, AI Studio, Claude, ChatGPT) without Markdown fence corruption or shell execution.

## Why Heredocs and Markdown Fences Fail

Clipboard round-trips between a local repo and a web chat UI fail in three predictable ways:

1. **Shell heredocs (`cat << 'EOF'`) collide and execute untrusted code.** Any test or source file containing `EOF` prematurely terminates the heredoc, and piping raw LLM output into `sh` turns every hallucinated backtick or prompt injection into arbitrary code execution.
2. **Markdown fences (`` ``` ``) cannot nest reliably.** Packing `.md` documentation, nested JS template literals, or code examples splits outer fences in half. Worse, browser "Copy" buttons routinely strip or mangle outer code blocks.
3. **Naive directory dumps ignore Git state.** Globbing files without Git awareness sweeps up `node_modules/`, build artifacts, `.git/info/exclude` secrets, and binary blobs.

`@codin-gg/ctx` replaces all three with a MIME-style cryptographic nonce boundary (`@@CTX_<6-hex>@@`). Every snapshot mints a fresh collision-free 24-bit hex tag, packs Git-visible UTF-8 files plus a strict output contract to `stdout`, and unpacks conversational or Markdown-polluted responses from `stdin` straight onto disk using pure `node:fs` calls.

## Why Not Just Use `git diff` and `git apply`?

On paper (for humans with calculators), `git apply` looks way more elegant and token-efficient. Against an actual LLM and a browser clipboard, raw `git diff` falls apart for three infuriating reasons:

1. **LLMs can't count line numbers to save their lives (`@@ -42,7 +42,9 @@`).** `git apply` strictly checks every hunk's line math (`7` old lines, `9` new lines). LLMs stream tokens top-to-bottom—they have to guess the `@@ -42,7 +42,9 @@` header *before* they finish writing the hunk body. Add or drop a single blank line mid-hunk and `git apply` screams `error: corrupt patch` and aborts the whole patch.
2. **Browser clipboards murder whitespace.** Unified diffs require an exact leading space on every unchanged context line—including a single space (`" "`) on empty blank lines. Browser chat inputs routinely collapse leading spaces before `- foo` into Markdown bullets (turning an indented YAML context line into a `-` deletion!), while "Copy" buttons strip trailing spaces and turn `" "` into `""`, which `git apply` rejects on sight.
3. **Fresh chats still need the full snapshot anyway.** Even if a model replied with a patch, `git diff` only describes deltas—you still need `ctx pack` to serialize the current repo state into your clipboard to start the conversation.

That is why coding agents under the hood overwhelmingly favor whole-file blocks (or line-numberless search/replace) over raw unified diff hunks. With `ctx`, the model emits dead-simple whole-file `FILE` frames that don't require arithmetic, and `ctx unpack --dry-run` runs real local `git diff` on your machine so you still get clean human diff reviews before anything touches disk.

## Wire Grammar

```text
# SNAPSHOT: my-repo
# FILES (2):
# - README.md
# - src/index.js

@@CTX_a1b2c3@@ FILE README.md
# my-repo
@@CTX_a1b2c3@@ END

@@CTX_a1b2c3@@ FILE src/index.js
export const ok = true
@@CTX_a1b2c3@@ END

# OUTPUT PROTOCOL (STRICT)
Wrap your entire reply in one outer ~~~~text fence. Emit ONLY created, modified, or deleted files (tags at column 0, no inner code fences):
~~~~text
@@CTX_a1b2c3@@ FILE <posix/relative/path>
<full file content>
@@CTX_a1b2c3@@ END
@@CTX_a1b2c3@@ DELETE <posix/relative/path>
~~~~

# TASK
Add input validation to src/index.js
```

When the LLM responds—even if it wraps its answer in conversational prose, CRLF line endings, or disobedient inner ```` ```js ```` fences—`ctx unpack` extracts only valid `FILE` and `DELETE` frames, validates every target path atomically, and applies the changes.

## Install & CLI Usage

Requires **Node.js `>= 18.0.0`**. Zero runtime dependencies.

```sh
npm install -g @codin-gg/ctx
# or run directly:
npx @codin-gg/ctx --help
```

### Pack a repository snapshot

`ctx` writes **only** the wire payload to `stdout` and emits human diagnostics to `stderr`, keeping `ctx | pbcopy` 100% clean:

```sh
# Pack entire Git working tree (tracked + untracked, excluding lockfiles by default)
ctx | pbcopy

# Pack specific paths with a task prompt
ctx src/ test/ -m "Fix off-by-one in parser and add regression test" | pbcopy

# Read-only query / audit (omits # OUTPUT PROTOCOL (STRICT) so the LLM replies in prose or JSON)
ctx src/ -q -m "Audit parseOps for edge cases and reply in 5 bullet points" | pbcopy

# Exclude custom directories, exact files, or globs (repeatable & comma-separated)
ctx -I dist,*.snap -I "test/**/*.fixture.js" | pbcopy

# Include lockfiles (or pass an explicit lockfile path like `ctx pack package-lock.json`)
ctx -L | pbcopy

# Explicit subcommand and deterministic nonce
ctx pack README.md src/index.js --nonce cafef0
```

Lockfiles (`package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `bun.lockb`, `Cargo.lock`, `Gemfile.lock`, `composer.lock`, `poetry.lock`, `uv.lock`) are skipped by default to save context window tokens unless `-L` / `--include-locks` is passed or the lockfile is explicitly listed in `[paths...]`.

Pass `-q` / `--no-protocol` for read-only snapshots (audits, security reviews, Q&A, or sub-agent queries) to omit `# OUTPUT PROTOCOL (STRICT)` while keeping `@@CTX_<6-hex>@@` file framing and `# TASK` intact.

### Unpack an LLM response

Copy the full LLM reply (prose and all) and pipe it into `ctx unpack`:

```sh
# Preview a colorized unified Git diff (a/<path> vs b/<path>) on stderr without touching disk
pbpaste | ctx unpack --dry-run

# Apply atomically onto disk
pbpaste | ctx unpack
```


## Shell Aliases (`cpack` / `cunpack`)

### `zsh` (`~/.zshrc`)

```zsh
alias cpack='ctx pack'
cunpack() { pbpaste | ctx unpack "$@" }
```

Usage:

```zsh
cpack src/ -m "Extract state machine" | pbcopy
cunpack --dry-run
cunpack
```

### `fish` (`~/.config/fish/config.fish`)

```fish
function cpack
    ctx pack $argv | pbcopy
end

function cunpack
    pbpaste | ctx unpack $argv
end
```

Usage:

```fish
cpack src/ -m "Extract state machine"
cunpack --dry-run
cunpack
```


## Programmatic ESM API

```js
import { pack, unpack, diffUnpack } from '@codin-gg/ctx'

const { output, files, skippedBinary, tag } = pack({
  cwd: process.cwd(),
  paths: ['src/'],
  ignore: ['dist', '*.snap'],
  includeLocks: false,
  protocol: true, // set false to omit # OUTPUT PROTOCOL (STRICT) for read-only queries
  task: 'Simplify error handling'
})

const preview = diffUnpack(llmResponseText, {
  cwd: process.cwd(),
  color: false
})
// preview.diff -> unified Git diff string; preview.written / preview.deleted -> string[]

const { written, deleted } = unpack(llmResponseText, {
  cwd: process.cwd(),
  dryRun: false
})
```


## Security Model

- **Zero Shell Execution**: `pack` invokes `execFileSync('git', ['ls-files', ...])` without a shell; `unpack` uses pure `node:fs` calls. LLM output is never evaluated.
- **Atomic Pre-Validation & Truncation Guard**: Every `FILE` and `DELETE` block is parsed and validated in memory before any directory is created or any file is written or deleted. Truncated/unclosed `FILE` blocks, empty paths, null bytes, absolute paths (`/etc/passwd`), `..` traversal escaping `cwd`, symlinks, and `.git` / `.git/*` targets abort the entire batch with zero disk mutations.
- **Self-Packing & Nested Snapshot Immunity**: `unpack` scans sequentially and pairs each `@@CTX_<hex>@@ FILE <path>` header solely with its matching `@@CTX_<same-hex>@@ END` line. Nested snapshots with different nonces and literal `@@CTX_<any>@@ DELETE ...` strings inside file bodies (such as tests or this README) remain inert data.
- **Disobedient Fence Guard**: If an LLM disobeys instructions and wraps a non-Markdown file body in a single outer ```` ```lang ... ``` ```` block, `unpack` peels that outer fence automatically while leaving `.md` files 100% untouched.
- **Binary & Symlink Skipping**: Null-byte (`0x00`) files and symlinks are skipped during `pack` so binary blobs and external files never leak into prompts.


## License

[0BSD](./LICENSE)
