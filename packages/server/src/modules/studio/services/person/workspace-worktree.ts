import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { personError } from '../../contracts/person'
import { requireExistingWorkspaceDirectory } from '../workspace/directory'

const execFileAsync = promisify(execFile)

export interface TaskWorktreeInfo {
  repo_root: string
  branch: string
  path: string
}

/**
 * Create an isolated git worktree for a parallel development task so concurrent workers
 * do not clobber each other's working tree or git status.
 */
export async function createTaskWorktree(workspace: string, taskId: string): Promise<TaskWorktreeInfo> {
  const root = requireExistingWorkspaceDirectory(workspace)
  let repoRoot: string
  try {
    const { stdout } = await execFileAsync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { timeout: 10_000 })
    repoRoot = stdout.trim()
  } catch {
    throw personError('isolate_worktree requires the bound workspace to be inside a git repository', 400)
  }
  if (!repoRoot) throw personError('Unable to locate git repository root for worktree isolation', 400)
  const shortId = taskId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'task'
  const branch = `studio/task-${shortId}`
  const worktreesDir = resolve(repoRoot, '.studio-worktrees')
  const worktreePath = join(worktreesDir, `task-${shortId}`)
  await mkdir(worktreesDir, { recursive: true })
  try {
    await execFileAsync('git', ['-C', repoRoot, 'worktree', 'add', '-b', branch, worktreePath, 'HEAD'], { timeout: 30_000 })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw personError(`Failed to create git worktree (${branch}): ${message.slice(0, 300)}`, 409)
  }
  return { repo_root: repoRoot, branch, path: worktreePath }
}

export async function getWorktreeStatus(worktree: TaskWorktreeInfo) {
  const { stdout: statusOut } = await execFileAsync('git', ['-C', worktree.path, 'status', '--short'], { timeout: 10_000 })
  const { stdout: diffStat } = await execFileAsync('git', ['-C', worktree.path, 'diff', '--stat'], { timeout: 10_000 })
  const { stdout: commitsOut } = await execFileAsync('git', ['-C', worktree.repo_root, 'log', '--oneline', `HEAD..${worktree.branch}`], { timeout: 10_000 }).catch(() => ({ stdout: '' }))
  return {
    branch: worktree.branch,
    path: worktree.path,
    repo_root: worktree.repo_root,
    dirty: Boolean(statusOut.trim()),
    status_short: statusOut.trim().slice(0, 2000),
    diff_stat: diffStat.trim().slice(0, 2000),
    commits_ahead: commitsOut.trim() ? commitsOut.trim().split('\n') : [],
  }
}

export async function mergeTaskWorktree(worktree: TaskWorktreeInfo) {
  const status = await getWorktreeStatus(worktree)
  if (status.dirty) throw personError('Worktree has uncommitted changes; commit or clean them inside the task before merging', 409)
  try {
    const { stdout } = await execFileAsync('git', ['-C', worktree.repo_root, 'merge', '--no-ff', worktree.branch, '-m', `Merge ${worktree.branch}`], { timeout: 30_000 })
    return { merged: true, branch: worktree.branch, output: stdout.trim().slice(0, 1500) }
  } catch (error: any) {
    await execFileAsync('git', ['-C', worktree.repo_root, 'merge', '--abort'], { timeout: 10_000 }).catch(() => {})
    throw personError(`Merge conflict or failure on ${worktree.branch}: ${String(error?.stderr || error?.message || error).slice(0, 400)}`, 409)
  }
}

export async function removeTaskWorktree(worktree: TaskWorktreeInfo) {
  await execFileAsync('git', ['-C', worktree.repo_root, 'worktree', 'remove', '--force', worktree.path], { timeout: 20_000 })
  await execFileAsync('git', ['-C', worktree.repo_root, 'branch', '-D', worktree.branch], { timeout: 10_000 }).catch(() => {})
  return { removed: true, branch: worktree.branch, path: worktree.path }
}
