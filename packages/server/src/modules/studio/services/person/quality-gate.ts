import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { personError } from '../../contracts/person'
import { requireExistingWorkspaceDirectory } from '../workspace/directory'

const execFileAsync = promisify(execFile)
const GATE_DIR = '.studio'
const GATE_FILE = 'project-gate.json'
const ALLOWED_BINS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'node', 'python3', 'pytest', 'cargo', 'go', 'make', 'tsc', 'vitest'])

export interface QualityGateCommand {
  name: string
  bin: string
  args: string[]
  timeout_seconds?: number
}

export interface QualityGateConfig {
  enabled: boolean
  commands: QualityGateCommand[]
  max_auto_retries: number
}

export interface QualityGateCheckResult {
  name: string
  bin: string
  args: string[]
  exit_code: number
  passed: boolean
  output: string
}

export interface QualityGateRunResult {
  configured: boolean
  passed: boolean
  max_auto_retries: number
  checks: QualityGateCheckResult[]
  git_diff_stat: string
  summary_markdown: string
}

function resolveGatePath(workspace: string) {
  const root = requireExistingWorkspaceDirectory(workspace)
  const dir = resolve(root, GATE_DIR)
  const file = resolve(dir, GATE_FILE)
  const rel = relative(root, file)
  if (isAbsolute(rel) || rel.startsWith('..')) throw personError('Quality gate config path escapes workspace', 403)
  return { root, dir, file, relativePath: `${GATE_DIR}/${GATE_FILE}` }
}

export function validateQualityGateConfig(raw: unknown): QualityGateConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw personError('Invalid quality gate config')
  const obj = raw as Record<string, unknown>
  const enabled = obj.enabled !== false
  const maxRetries = obj.max_auto_retries === undefined ? 2 : Number(obj.max_auto_retries)
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > 5) throw personError('max_auto_retries must be 0..5')
  if (!Array.isArray(obj.commands) || obj.commands.length > 10) throw personError('commands must be an array of up to 10 items')
  const commands: QualityGateCommand[] = obj.commands.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw personError(`Invalid command at index ${idx}`)
    const rec = item as Record<string, unknown>
    const name = String(rec.name || '').trim().slice(0, 80)
    const bin = String(rec.bin || '').trim()
    if (!name || !bin) throw personError(`Command at index ${idx} requires name and bin`)
    if (!ALLOWED_BINS.has(bin)) throw personError(`Unsupported quality gate binary "${bin}"; allowed: ${[...ALLOWED_BINS].join(', ')}`)
    const args = Array.isArray(rec.args) ? rec.args.map(arg => String(arg)) : []
    if (args.length > 30 || args.some(arg => arg.length > 300)) throw personError(`Invalid args for command "${name}"`)
    const timeoutSeconds = rec.timeout_seconds === undefined ? 120 : Number(rec.timeout_seconds)
    if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 600) throw personError(`Invalid timeout_seconds for "${name}"`)
    return { name, bin, args, timeout_seconds: timeoutSeconds }
  })
  return { enabled, commands, max_auto_retries: maxRetries }
}

export async function readProjectQualityGate(workspace: string): Promise<{ exists: boolean; path: string; config: QualityGateConfig | null }> {
  const { file, relativePath } = resolveGatePath(workspace)
  if (!existsSync(file)) return { exists: false, path: relativePath, config: null }
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return { exists: true, path: relativePath, config: validateQualityGateConfig(raw) }
  } catch {
    return { exists: true, path: relativePath, config: null }
  }
}

export async function writeProjectQualityGate(workspace: string, configInput: unknown) {
  const config = validateQualityGateConfig(configInput)
  const { dir, file, relativePath } = resolveGatePath(workspace)
  await mkdir(dir, { recursive: true })
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  const info = await stat(file)
  return { saved: true, path: relativePath, bytes: info.size, config }
}

async function captureGitDiffStat(workspace: string): Promise<string> {
  try {
    const { stdout: statOut } = await execFileAsync('git', ['-C', workspace, 'diff', '--stat'], { timeout: 10_000 })
    const { stdout: statusOut } = await execFileAsync('git', ['-C', workspace, 'status', '--short'], { timeout: 10_000 })
    const parts = []
    if (statOut.trim()) parts.push(statOut.trim().slice(0, 2000))
    if (statusOut.trim()) parts.push(`Status:\n${statusOut.trim().slice(0, 1500)}`)
    return parts.join('\n')
  } catch {
    return ''
  }
}

export async function runProjectQualityGate(workspace: string): Promise<QualityGateRunResult> {
  const { exists, config } = await readProjectQualityGate(workspace)
  const gitDiffStat = await captureGitDiffStat(workspace)
  if (!exists || !config || !config.enabled || !config.commands.length) {
    const summary = gitDiffStat ? `\n\n## Workspace Change Evidence (git)\n\`\`\`\n${gitDiffStat}\n\`\`\`` : ''
    return { configured: false, passed: true, max_auto_retries: 0, checks: [], git_diff_stat: gitDiffStat, summary_markdown: summary }
  }
  const checks: QualityGateCheckResult[] = []
  let allPassed = true
  for (const cmd of config.commands) {
    try {
      const { stdout, stderr } = await execFileAsync(cmd.bin, cmd.args, {
        cwd: workspace,
        timeout: (cmd.timeout_seconds || 120) * 1000,
        maxBuffer: 1024 * 1024,
      })
      const combined = [stdout, stderr].filter(Boolean).join('\n').trim().slice(-2000)
      checks.push({ name: cmd.name, bin: cmd.bin, args: cmd.args, exit_code: 0, passed: true, output: combined })
    } catch (error: any) {
      allPassed = false
      const code = typeof error?.code === 'number' ? error.code : 1
      const combined = [error?.stdout, error?.stderr, error?.message].filter(Boolean).join('\n').trim().slice(-2500)
      checks.push({ name: cmd.name, bin: cmd.bin, args: cmd.args, exit_code: code, passed: false, output: combined })
    }
  }
  const lines = [
    `\n\n## L1 Mechanical Quality Gate (${allPassed ? 'PASSED' : 'FAILED'})`,
    ...checks.map(c => `- [${c.passed ? 'PASS' : 'FAIL'}] ${c.name} (\`${c.bin} ${c.args.join(' ')}\`, exit=${c.exit_code})${c.passed ? '' : `\n\`\`\`\n${c.output}\n\`\`\``}`),
  ]
  if (gitDiffStat) lines.push(`### Workspace Diff Evidence\n\`\`\`\n${gitDiffStat}\n\`\`\``)
  return {
    configured: true,
    passed: allPassed,
    max_auto_retries: config.max_auto_retries,
    checks,
    git_diff_stat: gitDiffStat,
    summary_markdown: lines.join('\n'),
  }
}
