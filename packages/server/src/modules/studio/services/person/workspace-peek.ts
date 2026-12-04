import { execFile } from 'node:child_process'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { isUtf8 } from 'node:buffer'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { personError } from '../../contracts/person'
import { requireExistingWorkspaceDirectory } from '../workspace/directory'

const IGNORED_ENTRIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
])

const MARKER_FILES = [
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'Makefile',
  'Dockerfile',
  'README.md',
  'AGENTS.md',
  'CLAUDE.md',
]

const SENSITIVE_NAME = /(?:^\.env(?:\.|$)|\.pem$|\.key$|\.p12$|\.pfx$|^id_(?:rsa|ed25519|ecdsa)|credentials?|secrets?)/i
const MAX_OVERVIEW_ENTRIES = 60
const MAX_PREVIEW_CHARS = 1500
const MAX_FILE_READ_CHARS = 6000
const MAX_TEXT_FILE_BYTES = 512_000

function execGit(cwd: string, args: string[]): Promise<string> {
  return new Promise(resolveOut => {
    execFile('git', args, { cwd, timeout: 2500 }, (err, stdout) => {
      if (err) return resolveOut('')
      resolveOut(stdout.trim())
    })
  })
}

function assertInsideWorkspace(root: string, target: string): string {
  const rel = relative(root, target)
  const sep = process.platform === 'win32' ? '\\' : '/'
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw personError('Path is outside the bound workspace', 403)
  }
  return rel
}

function isSensitivePath(relPath: string): boolean {
  const parts = relPath.split(/[\\/]/).filter(Boolean)
  return parts.some(part => SENSITIVE_NAME.test(part))
}

async function readSafeTextSlice(target: string, offset: number, limit: number): Promise<{ content: string; next_offset: number | null; size: number }> {
  const info = await stat(target)
  if (!info.isFile()) throw personError('Target path must be a regular file')
  if (info.size > MAX_TEXT_FILE_BYTES) {
    throw personError(`File is too large for lightweight peek (${info.size} bytes; max ${MAX_TEXT_FILE_BYTES})`)
  }
  const file = await open(target, 'r')
  let bytes: Buffer
  try {
    const sample = Buffer.alloc(Math.min(info.size, 4096))
    const { bytesRead } = await file.read(sample, 0, sample.length, 0)
    if (sample.subarray(0, bytesRead).some(byte => byte < 32 && ![9, 10, 13].includes(byte))) {
      throw personError('Binary file cannot be inspected with workspace peek')
    }
    bytes = await file.readFile()
  } finally {
    await file.close()
  }
  if (!isUtf8(bytes) || bytes.some(byte => byte < 32 && ![9, 10, 13].includes(byte))) {
    throw personError('Binary file cannot be inspected with workspace peek')
  }
  const text = bytes.toString('utf8')
  const start = Math.max(0, Math.min(text.length, offset))
  const slice = text.slice(start, start + limit)
  return {
    content: slice,
    next_offset: start + limit < text.length ? start + limit : null,
    size: info.size,
  }
}

export async function peekPersonWorkspace(workspace: string, filePath?: string, offset = 0) {
  const normalized = requireExistingWorkspaceDirectory(workspace)
  const root = await realpath(normalized)

  if (filePath && filePath.trim()) {
    const target = await realpath(resolve(root, filePath.trim()))
    const rel = assertInsideWorkspace(root, target)
    if (isSensitivePath(rel)) {
      throw personError('Sensitive file is blocked from workspace peek', 403)
    }
    const read = await readSafeTextSlice(target, offset, MAX_FILE_READ_CHARS)
    return {
      mode: 'file' as const,
      workspace: root,
      path: rel.replaceAll('\\', '/'),
      ...read,
    }
  }

  const rawEntries = await readdir(root, { withFileTypes: true })
  const entries = rawEntries
    .filter(entry => !IGNORED_ENTRIES.has(entry.name))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, MAX_OVERVIEW_ENTRIES)
    .map(entry => (entry.isDirectory() ? `${entry.name}/` : entry.name))

  const entrySet = new Set(rawEntries.map(entry => entry.name))
  const markers = MARKER_FILES.filter(name => entrySet.has(name))

  const [branch, gitStatus] = await Promise.all([
    execGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']),
    execGit(root, ['status', '--short']),
  ])

  const previews: Record<string, string> = {}
  let budget = MAX_PREVIEW_CHARS
  for (const candidate of ['README.md', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod']) {
    if (budget <= 150 || !entrySet.has(candidate)) continue
    try {
      const target = await realpath(resolve(root, candidate))
      assertInsideWorkspace(root, target)
      const slice = await readSafeTextSlice(target, 0, Math.min(budget, 900))
      if (slice.content.trim()) {
        previews[candidate] = slice.content.trim()
        budget -= slice.content.length
      }
    } catch {
      // Ignore unreadable or oversized marker files in overview mode
    }
  }

  return {
    mode: 'overview' as const,
    workspace: root,
    name: basename(root),
    entries,
    truncated_entries: rawEntries.length > MAX_OVERVIEW_ENTRIES,
    markers,
    git: branch ? { branch, dirty: Boolean(gitStatus), status_preview: gitStatus.split('\n').slice(0, 15).join('\n') } : null,
    previews,
  }
}
