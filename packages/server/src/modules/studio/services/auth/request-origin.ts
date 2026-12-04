import type { Context } from 'koa'

function normalizedAddress(value: string): string {
  const trimmed = value.trim().toLowerCase()
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed
}

function isLoopbackAddress(value: string): boolean {
  const address = normalizedAddress(value)
  return address === '127.0.0.1' || address === '::1' || address === 'localhost'
}

function socketAddress(ctx: Context): string {
  return normalizedAddress(String(ctx.req?.socket?.remoteAddress || ''))
}

function requestHostname(value: string): string {
  const host = value.split(',')[0]?.trim() || ''
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    return (end > 1 ? host.slice(1, end) : host).toLowerCase()
  }
  return host.replace(/:\d+$/, '').toLowerCase()
}

/**
 * 本机控制台：TCP 对端是回环，且请求没有经过 nginx / SSH 隧道附加的转发头。
 * hermes.aiwzd.vip 虽然最终也连到 127.0.0.1，但 nginx 会带上 X-Forwarded-For，因此不算本机。
 */
export function isLocalConsoleRequest(ctx: Context): boolean {
  if (!isLoopbackAddress(socketAddress(ctx))) return false
  if (ctx.get('x-forwarded-for') || ctx.get('x-forwarded-host') || ctx.get('forwarded')) return false
  const hostname = requestHostname(String(ctx.host || ctx.get('host') || ''))
  if (hostname && !isLoopbackAddress(hostname)) return false
  return true
}
