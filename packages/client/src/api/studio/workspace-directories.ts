import { request } from '@/api/client'

export interface WorkspaceDirectory {
  path: string
  isFavorite: boolean
  lastUsed: number
  useCount: number
  createdAt: number
  updatedAt: number
}

export interface WorkspaceDirectoriesResponse { directories: WorkspaceDirectory[] }

export function sameWorkspaceDirectoryPath(left: string, right: string): boolean {
  if (!left.trim() || !right.trim()) return false
  const key = (path: string) => /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\')
    ? path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    : path.replace(/\/+$/, '')
  return key(left.trim()) === key(right.trim())
}

export interface DirAutocompleteItem {
  path: string
  name: string
  parent: string
  matchType: 'exact' | 'prefix' | 'search'
}

export interface DirAutocompleteResponse {
  ok?: boolean
  base: string
  parentDir: string | null
  items: DirAutocompleteItem[]
}

const endpoint = '/api/studio/workspace/directories'
export function fetchWorkspaceDirectories() {
  return request<WorkspaceDirectoriesResponse>(endpoint)
}
export function recordWorkspaceDirectory(path: string) {
  return request<WorkspaceDirectoriesResponse>(endpoint, { method: 'POST', body: JSON.stringify({ path }) })
}
export function setWorkspaceDirectoryFavorite(path: string, favorite: boolean) {
  return request<WorkspaceDirectoriesResponse>(endpoint, { method: 'PATCH', body: JSON.stringify({ path, favorite }) })
}
export async function autocompleteWorkspaceDirs(
  q: string,
  limit = 30,
): Promise<DirAutocompleteResponse> {
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (limit) params.set('limit', String(limit))
  const qs = params.toString()
  try {
    const res = await request<DirAutocompleteResponse>(
      `/api/studio/workspace/autocomplete${qs ? `?${qs}` : ''}`,
    )
    return {
      base: res?.base || '',
      parentDir: res?.parentDir ?? null,
      items: Array.isArray(res?.items) ? res.items : [],
    }
  } catch {
    return { base: '', parentDir: null, items: [] }
  }
}
