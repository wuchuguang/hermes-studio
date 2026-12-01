import { readdir, access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

/** Directories a project is usually cloned/created under; extend with HERMES_PERSON_WORKSPACE_ROOTS (':' or ';' separated). */
const DEFAULT_ROOT_NAMES = ['node-projects', 'git-repo', 'projects', 'code', 'dev', 'repos', 'workspace', 'work', 'src', 'Documents', 'Desktop']
const PROJECT_MARKERS = ['.git', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'README.md', 'AGENTS.md']
const SKIP = new Set(['node_modules', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', 'Library', 'Applications', 'Pictures', 'Music', 'Movies'])
export const WORKSPACE_SEARCH_LIMIT = 10
const MAX_VISITED_DIRS = 3000

const normalizeKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '')

async function isDirectory(path: string): Promise<boolean> {
  try { await access(path); return true } catch { return false }
}

async function hasProjectMarker(dir: string): Promise<boolean> {
  try { const entries = new Set(await readdir(dir)); return PROJECT_MARKERS.some(marker => entries.has(marker)) } catch { return false }
}

/** Existing default roots: env-configured dirs first, then the usual code directories under $HOME. */
export async function defaultWorkspaceSearchRoots(): Promise<string[]> {
  const extra = (process.env.HERMES_PERSON_WORKSPACE_ROOTS || '').split(/[:;]/).map(s => s.trim()).filter(Boolean)
  const roots: string[] = []
  for (const dir of [...extra, ...DEFAULT_ROOT_NAMES.map(name => join(homedir(), name))]) {
    if (!roots.includes(dir) && await isDirectory(dir)) roots.push(dir)
  }
  return roots
}

/**
 * Breadth-first name search under `roots` (depth <= maxDepth). Exact (normalized) basename
 * matches rank before substring matches; hidden and dependency directories are never entered.
 */
export async function findWorkspaceCandidates(name: string, roots: string[], options: { maxDepth?: number; limit?: number } = {}) {
  const needle = normalizeKey(name)
  const loose = name.trim().toLowerCase()
  if (!needle) return []
  const maxDepth = options.maxDepth ?? 3
  const limit = options.limit ?? WORKSPACE_SEARCH_LIMIT
  const exact: string[] = []
  const partial: string[] = []
  const seen = new Set<string>()
  const queue: Array<{ dir: string; depth: number }> = []
  const consider = (path: string) => {
    const lower = basename(path).toLowerCase()
    const key = normalizeKey(lower)
    if (key === needle) exact.push(path)
    else if (key.includes(needle) || lower.includes(loose)) partial.push(path)
  }
  for (const root of roots) { consider(root); queue.push({ dir: root, depth: 0 }) }
  let visited = 0
  while (queue.length && visited < MAX_VISITED_DIRS) {
    const { dir, depth } = queue.shift()!
    visited++
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue
      const path = join(dir, entry.name)
      if (seen.has(path)) continue
      seen.add(path)
      consider(path)
      if (depth + 1 <= maxDepth && exact.length + partial.length < limit * 4) queue.push({ dir: path, depth: depth + 1 })
    }
  }
  const ordered = [...new Set([...exact, ...partial])].slice(0, limit)
  return Promise.all(ordered.map(async path => ({ path, exact: exact.includes(path), project: await hasProjectMarker(path) })))
}
