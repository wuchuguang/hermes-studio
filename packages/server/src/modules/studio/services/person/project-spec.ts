import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, resolve, isAbsolute } from 'node:path'
import { personError } from '../../contracts/person'
import { requireExistingWorkspaceDirectory } from '../workspace/directory'

const SPEC_DIR = '.studio'
const SPEC_FILE = 'project-spec.md'
const MAX_SPEC_BYTES = 32_000
const MAX_PROMPT_CHARS = 8_000

function resolveSpecPath(workspace: string) {
  const root = requireExistingWorkspaceDirectory(workspace)
  const dir = resolve(root, SPEC_DIR)
  const file = resolve(dir, SPEC_FILE)
  const rel = relative(root, file)
  if (isAbsolute(rel) || rel.startsWith('..')) throw personError('Project spec path escapes workspace', 403)
  return { root, dir, file, relativePath: `${SPEC_DIR}/${SPEC_FILE}` }
}

export async function readPersonProjectSpec(workspace: string) {
  const { file, relativePath } = resolveSpecPath(workspace)
  try {
    const info = await stat(file)
    if (!info.isFile()) return { exists: false, path: relativePath, content: '', updated_at: null }
    const raw = await readFile(file, 'utf8')
    return { exists: true, path: relativePath, content: raw.slice(0, MAX_SPEC_BYTES), updated_at: info.mtimeMs }
  } catch {
    return { exists: false, path: relativePath, content: '', updated_at: null }
  }
}

export async function writePersonProjectSpec(workspace: string, content: string) {
  const text = String(content ?? '')
  if (Buffer.byteLength(text, 'utf8') > MAX_SPEC_BYTES) {
    throw personError(`Project spec exceeds ${MAX_SPEC_BYTES} bytes limit`)
  }
  const { dir, file, relativePath } = resolveSpecPath(workspace)
  await mkdir(dir, { recursive: true })
  await writeFile(file, text, 'utf8')
  const info = await stat(file)
  return { saved: true, path: relativePath, bytes: info.size, updated_at: info.mtimeMs }
}

/** Synchronous, fail-safe prompt snippet for worker dispatch. */
export function projectSpecPromptSection(workspace: string): string {
  try {
    const { file } = resolveSpecPath(workspace)
    if (!existsSync(file)) return ''
    const raw = readFileSync(file, 'utf8').trim()
    if (!raw) return ''
    const clipped = raw.length > MAX_PROMPT_CHARS ? `${raw.slice(0, MAX_PROMPT_CHARS)}\n...(truncated; read .studio/project-spec.md for full spec)` : raw
    return `\n\n## Project Decisions & Constraints (.studio/project-spec.md)\nFollow these project-wide decisions unless the task brief explicitly overrides them:\n${clipped}`
  } catch {
    return ''
  }
}
