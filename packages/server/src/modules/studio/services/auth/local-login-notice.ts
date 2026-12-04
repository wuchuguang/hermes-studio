import { execFile } from 'child_process'
import { logger } from '../../public/logging'

function appleString(value: string): string {
  const clean = value.replace(/[^\u0020-\u007e\u4e00-\u9fff（）：，。·]/g, ' ').slice(0, 140)
  return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** 公网登录发起后通知当前 macOS 用户。窗口在后台时仍能看到。 */
export function notifyLocalLoginApproval(input: { username: string; ip: string; label: string; challengeId: string }): void {
  if (process.platform !== 'darwin') return
  const body = `${input.username} 正在从 ${input.label}（${input.ip}）登录，请在本机 Studio 确认`
  const script = `display notification ${appleString(body)} with title ${appleString('Hermes Studio 登录确认')}`
  execFile('osascript', ['-e', script], { timeout: 4000 }, (err) => {
    if (!err) return
    logger.warn(
      { username: input.username, ip: input.ip, challengeId: input.challengeId, reason: err.stack || err.message },
      '发送本机登录确认通知失败',
    )
  })
}
