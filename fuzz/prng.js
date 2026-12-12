export function * mulberry32 (seed) {
  let a = seed >>> 0
  while (true) {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    yield ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function createRng (seed) {
  const gen = mulberry32(seed)
  const float = () => gen.next().value
  const int = (min, max) => Math.floor(float() * (max - min + 1)) + min
  const bool = (p = 0.5) => float() < p
  const pick = (arr) => arr[int(0, arr.length - 1)]
  const hex6 = () => int(0, 0xffffff).toString(16).padStart(6, '0')
  return { float, int, bool, pick, hex6 }
}

export const SAFE_DIRS = ['', 'src', 'src/core', 'lib/utils', 'docs', 'test/fixtures']
export const SAFE_STEMS = ['index', 'pack', 'unpack', 'readme', 'config', 'notes', 'workflow']
export const SAFE_EXTS = ['.js', '.mjs', '.json', '.md', '.yml', '.txt', '.snap', '.bak']

export const EVIL_PATHS = [
  '',
  '   ',
  '.',
  '..',
  '../evil.js',
  '../../etc/passwd',
  'src/../../outside.txt',
  '/etc/passwd',
  '\\windows\\system32',
  'C:\\Windows\\win.ini',
  'd:secret.txt',
  '.git',
  '.git/config',
  '.git/hooks/pre-commit',
  'sub/.git/HEAD',
  'sub\\.git\\HEAD',
  'a\\..\\..\\outside.js',
  'a/../.git/index',
  'null\0byte.js',
  'link/escaped.js',
  'dir-conflict',
  'outside.txt/child.js'
]

export const PROSE_NOISE = [
  'Sure! Here are the updated files you asked for:',
  'I refactored the module while keeping backwards compatibility.',
  'Let me know if you want any follow-up tweaks!',
  '### Summary of Changes',
  '- Updated exports and edge-case guards'
]
