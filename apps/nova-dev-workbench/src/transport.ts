/** 含认证信息的请求和响应不写进日志。失败只通过稳定错误码公开。 */
export class Fault extends Error {
  constructor(readonly code: string, readonly status: number) { super(code) }
}

/** 读取有大小上限的 JSON；包含未声明 Content-Length 的响应。 */
export async function readJson(message: Request | Response, limit: number): Promise<unknown> {
  const reader = message.body?.getReader()
  if (!reader) throw new Fault('invalid', 400)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let json = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) throw new Fault('too_large', 413)
      json += decoder.decode(value, { stream: true })
    }
    return JSON.parse(json + decoder.decode())
  } catch (error) {
    await reader.cancel().catch((_cancelError: unknown) => { /* 已关闭的流无需再次取消。 */ })
    if (error instanceof Fault) throw error
    throw new Fault('invalid', 400)
  } finally {
    reader.releaseLock()
  }
}

/** 响应不进入代理缓存。 */
export const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
