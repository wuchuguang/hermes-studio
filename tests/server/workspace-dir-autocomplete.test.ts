import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { autocompleteWorkspaceDirs } from '../../packages/server/src/modules/studio/services/workspace/dir-autocomplete'

describe('autocompleteWorkspaceDirs', () => {
  let root: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hermes-dir-ac-'))
    await mkdir(join(root, 'alpha-project', 'packages', 'client'), { recursive: true })
    await mkdir(join(root, 'alpha-tools'), { recursive: true })
    await mkdir(join(root, 'beta-app'), { recursive: true })
    await mkdir(join(root, 'git-repo', 'hermes-studio'), { recursive: true })
    await mkdir(join(root, 'git-repo', 'hermes-docs'), { recursive: true })
    await mkdir(join(root, '.hermes'), { recursive: true })
    await writeFile(join(root, 'alpha-file.txt'), 'not a directory')
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('lists immediate non-hidden subdirectories of base when input is empty', async () => {
    const res = await autocompleteWorkspaceDirs('', { base: root })
    const names = res.items.map((i) => i.name)
    expect(res.parentDir).toBe(root)
    expect(names).toEqual(['alpha-project', 'alpha-tools', 'beta-app', 'git-repo'])
    expect(names).not.toContain('.hermes')
    expect(names).not.toContain('alpha-file.txt')
  })

  it('completes directories by path prefix and excludes files', async () => {
    const res = await autocompleteWorkspaceDirs(join(root, 'alpha'), { base: root })
    expect(res.parentDir).toBe(root)
    expect(res.items.map((i) => i.name)).toEqual(['alpha-project', 'alpha-tools'])
    expect(res.items.every((i) => i.matchType === 'prefix')).toBe(true)
  })

  it('lists children when input ends with a trailing separator', async () => {
    const res = await autocompleteWorkspaceDirs(`${join(root, 'git-repo')}/`, { base: root })
    expect(res.parentDir).toBe(join(root, 'git-repo'))
    expect(res.items.map((i) => i.name)).toEqual(['hermes-docs', 'hermes-studio'])
  })

  it('matches nested path prefixes accurately', async () => {
    const res = await autocompleteWorkspaceDirs(join(root, 'git-repo', 'hermes-s'), { base: root })
    expect(res.items).toHaveLength(1)
    expect(res.items[0].name).toBe('hermes-studio')
    expect(res.items[0].path).toBe(join(root, 'git-repo', 'hermes-studio'))
  })

  it('includes hidden directories only when leaf prefix starts with a dot', async () => {
    const hidden = await autocompleteWorkspaceDirs(join(root, '.her'), { base: root })
    expect(hidden.items.map((i) => i.name)).toEqual(['.hermes'])

    const normal = await autocompleteWorkspaceDirs(join(root, 'her'), { base: root })
    expect(normal.items.map((i) => i.name)).not.toContain('.hermes')
  })

  it('supports plain keyword search for nested directories under base', async () => {
    const res = await autocompleteWorkspaceDirs('hermes-studio', { base: root })
    expect(res.items.some((i) => i.path === join(root, 'git-repo', 'hermes-studio'))).toBe(true)
  })

  it('returns empty items safely for non-existent paths and null bytes', async () => {
    const missing = await autocompleteWorkspaceDirs(join(root, 'does-not-exist', 'sub'), { base: root })
    expect(missing.items).toEqual([])

    const bad = await autocompleteWorkspaceDirs(`${root}\0/evil`, { base: root })
    expect(bad.items).toEqual([])
  })
})
