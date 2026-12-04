import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { logger } from '../../public/logging'

interface MemoryCommand {
  bun: string
  script: string
}

let command: MemoryCommand | null | undefined
let missingLogged = false

function resolveCommand(): MemoryCommand | null {
  if (command !== undefined) return command
  const fromEnv = process.env.MEMORY_MCP_SERVER?.trim()
  if (fromEnv) {
    command = {
      bun: process.env.MEMORY_MCP_BUN?.trim() || 'bun',
      script: fromEnv.endsWith('call.ts') ? fromEnv : fromEnv.replace(/index\.ts$/, 'call.ts'),
    }
    return command
  }
  try {
    const text = readFileSync(join(homedir(), '.hermes', 'config.yaml'), 'utf8')
    const blockStart = text.indexOf('\n  shared-memory:')
    const block = blockStart >= 0 ? text.slice(blockStart, blockStart + 600) : ''
    const bun = block.match(/command:\s*(\S+)/)?.[1]
    const script = block.match(/(\S+memory-mcp-server\/src\/index\.ts)/)?.[1]
    if (!bun || !script) {
      command = null
      return null
    }
    command = { bun, script: script.replace(/index\.ts$/, 'call.ts') }
    return command
  } catch (err) {
    command = null
    if (!missingLogged) {
      missingLogged = true
      logger.warn({ err }, '共享记忆命令未解析')
    }
    return null
  }
}

export function callSharedMemory(tool: 'write' | 'search' | 'context' | 'list' | 'forget', args: Record<string, unknown>): Promise<unknown> {
  const resolved = resolveCommand()
  if (!resolved) {
    if (!missingLogged) {
      missingLogged = true
      logger.warn('共享记忆未接通，Hermes 配置里没有 shared-memory 命令')
    }
    return Promise.resolve(null)
  }
  return new Promise(resolve => {
    execFile(resolved.bun, [resolved.script, tool, JSON.stringify(args)], { timeout: 8000 }, (err, stdout) => {
      if (err) {
        logger.warn({ err, tool }, '共享记忆调用失败')
        resolve(null)
        return
      }
      try {
        resolve(JSON.parse(stdout))
      } catch (parseErr) {
        logger.warn({ err: parseErr, tool }, '共享记忆结果无法解析')
        resolve(null)
      }
    })
  })
}
