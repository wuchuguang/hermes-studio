import { homedir } from 'os'
import { dirname, basename, join, resolve, sep, win32 as pathWin32 } from 'path'
import { readdir, stat } from 'fs/promises'
import { workspaceBaseDirectory } from './manager'
import { searchWorkspaceDirs } from './dir-search'

const DEFAULT_LIMIT = 30
const MAX_LIMIT = 100
const MAX_INPUT_LENGTH = 4096

export type DirAutocompleteMatchType = 'exact' | 'prefix' | 'search'

export interface DirAutocompleteItem {
  path: string
  name: string
  parent: string
  matchType: DirAutocompleteMatchType
}

export interface DirAutocompleteResult {
  base: string
  parentDir: string | null
  items: DirAutocompleteItem[]
}

export interface DirAutocompleteOptions {
  base?: string
  limit?: number
}

function clampLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_LIMIT
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)))
}

function isWindowsPath(value: string): boolean {
  return process.platform === 'win32' || /^[a-zA-Z]:([\\/]|$)/.test(value)
}

function expandTilde(input: string, home: string): string {
  if (input === '~') return home
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return join(home, input.slice(2))
  }
  return input
}

function isPathLikeInput(raw: string): boolean {
  return (
    raw === '~'
    || raw.startsWith('/')
    || raw.startsWith('\\')
    || raw.startsWith('~/')
    || raw.startsWith('~\\')
    || raw.startsWith('./')
    || raw.startsWith('../')
    || raw.startsWith('.\\')
    || raw.startsWith('..\\')
    || /^[a-zA-Z]:([\\/]|$)/.test(raw)
    || raw.includes('/')
    || raw.includes('\\')
  )
}

async function listDirectSubdirs(
  parentDir: string,
  namePrefix: string,
  limit: number,
  useWin32: boolean,
): Promise<DirAutocompleteItem[]> {
  let entries
  try {
    entries = await readdir(parentDir, { withFileTypes: true })
  } catch {
    return []
  }

  const needle = namePrefix.toLowerCase()
  const showHidden = needle.startsWith('.')
  const joinPath = useWin32 ? pathWin32.join : join

  const exact: DirAutocompleteItem[] = []
  const prefix: DirAutocompleteItem[] = []
  const partial: DirAutocompleteItem[] = []

  const candidates = entries.filter((entry) => {
    const name = entry.name
    if (!showHidden && name.startsWith('.')) return false
    if (!needle) return true
    return name.toLowerCase().includes(needle)
  })

  await Promise.all(candidates.map(async (entry) => {
    const fullPath = joinPath(parentDir, entry.name)
    let isDir = entry.isDirectory()
    if (!isDir && entry.isSymbolicLink()) {
      try {
        const info = await stat(fullPath)
        isDir = info.isDirectory()
      } catch {
        isDir = false
      }
    }
    if (!isDir) return

    const lower = entry.name.toLowerCase()
    if (!needle) {
      prefix.push({ path: fullPath, name: entry.name, parent: parentDir, matchType: 'prefix' })
    } else if (lower === needle) {
      exact.push({ path: fullPath, name: entry.name, parent: parentDir, matchType: 'exact' })
    } else if (lower.startsWith(needle)) {
      prefix.push({ path: fullPath, name: entry.name, parent: parentDir, matchType: 'prefix' })
    } else {
      partial.push({ path: fullPath, name: entry.name, parent: parentDir, matchType: 'search' })
    }
  }))

  const byName = (a: DirAutocompleteItem, b: DirAutocompleteItem) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

  exact.sort(byName)
  prefix.sort(byName)
  partial.sort(byName)

  return [...exact, ...prefix, ...partial].slice(0, limit)
}

/**
 * Autocomplete filesystem directories based on a user-typed prefix or keyword.
 *
 * - Empty input: lists immediate subdirectories of `base` (WORKSPACE_BASE or homedir).
 * - Path-like input (`/foo/ba`, `~/git/`, `repo/sub`): lists matching subdirectories
 *   inside the resolved parent directory, supporting hidden dirs when the leaf prefix
 *   starts with `.`.
 * - Plain keyword (`hermes`): combines direct matches in `base` with bounded fuzzy
 *   search under `base`.
 */
export async function autocompleteWorkspaceDirs(
  rawInput: string,
  options: DirAutocompleteOptions = {},
): Promise<DirAutocompleteResult> {
  const base = options.base?.trim() || workspaceBaseDirectory()
  const limit = clampLimit(options.limit)
  const raw = typeof rawInput === 'string' ? rawInput.trim() : ''

  if (raw.length > MAX_INPUT_LENGTH || raw.includes('\0')) {
    return { base, parentDir: null, items: [] }
  }

  // Empty input -> immediate children of base
  if (!raw) {
    const items = await listDirectSubdirs(base, '', limit, isWindowsPath(base))
    return { base, parentDir: base, items }
  }

  const home = homedir()
  const useWin32 = isWindowsPath(raw) || isWindowsPath(base)
  const ops = useWin32 ? pathWin32 : { dirname, basename, resolve }

  // Path-prefix mode
  if (isPathLikeInput(raw)) {
    // Bare `~` expands directly to listing home directory children
    if (raw === '~') {
      const items = await listDirectSubdirs(home, '', limit, useWin32)
      return { base, parentDir: home, items }
    }

    const expanded = expandTilde(raw, home)
    const hasTrailingSep = expanded.endsWith('/') || expanded.endsWith('\\')
    const normalized = /^[a-zA-Z]:$/.test(expanded) ? `${expanded}${sep}` : expanded

    // Resolve relative paths with slashes against base
    const isAbs = useWin32
      ? pathWin32.isAbsolute(normalized)
      : normalized.startsWith('/')
    const resolved = isAbs ? ops.resolve(normalized) : ops.resolve(base, normalized)

    let parentDir: string
    let namePrefix: string

    if (hasTrailingSep || /^[a-zA-Z]:[\\/]?$/.test(expanded) || resolved === '/' || resolved === '\\') {
      parentDir = resolved
      namePrefix = ''
    } else {
      parentDir = ops.dirname(resolved)
      namePrefix = ops.basename(resolved)
    }

    const items = await listDirectSubdirs(parentDir, namePrefix, limit, useWin32)
    return { base, parentDir, items }
  }

  // Plain name / keyword mode: direct children of base + fuzzy tree search
  const [directItems, searchHits] = await Promise.all([
    listDirectSubdirs(base, raw, limit, useWin32),
    searchWorkspaceDirs(raw, base),
  ])

  const seen = new Set<string>()
  const merged: DirAutocompleteItem[] = []
  const needle = raw.toLowerCase()

  for (const item of directItems) {
    if (seen.has(item.path)) continue
    seen.add(item.path)
    merged.push(item)
  }

  for (const hit of searchHits) {
    if (seen.has(hit.path)) continue
    seen.add(hit.path)
    const lower = hit.name.toLowerCase()
    const matchType: DirAutocompleteMatchType = lower === needle
      ? 'exact'
      : lower.startsWith(needle)
        ? 'prefix'
        : 'search'
    merged.push({
      path: hit.path,
      name: hit.name,
      parent: ops.dirname(hit.path),
      matchType,
    })
    if (merged.length >= limit) break
  }

  return {
    base,
    parentDir: null,
    items: merged.slice(0, limit),
  }
}
