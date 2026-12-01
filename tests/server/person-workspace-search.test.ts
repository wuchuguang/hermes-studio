import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { defaultWorkspaceSearchRoots, findWorkspaceCandidates } from '../../packages/server/src/modules/studio/services/person/workspace-search'

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'person-ws-search-'))
  await mkdir(join(root, 'center-browser-cmd'), { recursive: true })
  await writeFile(join(root, 'center-browser-cmd', 'package.json'), '{}')
  await mkdir(join(root, 'deep', 'nested', 'center-browser-cmd-http-dev'), { recursive: true })
  await mkdir(join(root, 'center-browser-cmd', 'node_modules', 'center-browser-cmd'), { recursive: true })
  await mkdir(join(root, '.hidden', 'center-browser-cmd'), { recursive: true })
})
afterAll(() => rm(root, { recursive: true, force: true }))

it('ranks exact (normalized) matches first, flags project markers and never enters node_modules or hidden dirs', async () => {
  const hits = await findWorkspaceCandidates('Center Browser Cmd', [root])
  expect(hits[0]).toMatchObject({ path: join(root, 'center-browser-cmd'), exact: true, project: true })
  expect(hits.map(hit => hit.path)).toEqual([join(root, 'center-browser-cmd'), join(root, 'deep', 'nested', 'center-browser-cmd-http-dev')])
})

it('matches a root that is itself the project and returns nothing for an unknown name', async () => {
  expect(await findWorkspaceCandidates('center-browser-cmd', [join(root, 'center-browser-cmd')])).toHaveLength(1)
  expect(await findWorkspaceCandidates('does-not-exist-xyz', [root])).toEqual([])
  expect(await findWorkspaceCandidates('   ', [root])).toEqual([])
})

it('keeps default roots to existing absolute directories', async () => {
  for (const dir of await defaultWorkspaceSearchRoots()) expect(dir.startsWith('/')).toBe(true)
})
