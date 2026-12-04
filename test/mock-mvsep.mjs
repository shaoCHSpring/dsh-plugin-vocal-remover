/**
 * 最小的 MVSEP 模拟服务，只实现插件用到的四条路由，用来在离线环境测试整条链路。
 * 不依赖任何第三方包；端口由系统分配，避免和本机其它服务撞车。
 */
import { createServer } from 'node:http'

/**
 * @param {object} [overrides]
 * @param {string[]} [overrides.statuses] 轮询时依次返回的状态，最后一个会一直重复
 * @param {'ok'|'invalid'|'html'} [overrides.history] token 校验接口的行为
 * @param {number} [overrides.createStatus] 创建任务接口的状态码
 * @param {object} [overrides.createResponse] 创建任务接口的响应体
 */
export async function startMockMvsep(overrides = {}) {
  const state = {
    createStatus: overrides.createStatus ?? 200,
    createResponse: overrides.createResponse ?? { success: true, data: { hash: 'mock-hash' } },
    statuses: [...(overrides.statuses ?? ['processing', 'done'])],
    history: overrides.history ?? 'ok',
    files: null,
    createBody: '',
    polls: 0,
  }

  let origin = ''

  const defaultFiles = () => [
    { filename: 'vocals.wav', url: `${origin}/files/vocal.wav` },
    { filename: 'instrumental.wav', url: `${origin}/files/instrumental.wav` },
  ]

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')

    if (req.method === 'POST' && url.pathname === '/api/separation/create') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      state.createBody = Buffer.concat(chunks).toString('latin1')
      return sendJson(res, state.createStatus, state.createResponse)
    }

    if (url.pathname === '/api/separation/get') {
      const index = Math.min(state.polls, state.statuses.length - 1)
      const status = state.statuses[index] ?? 'processing'
      state.polls += 1
      const data = { status }
      if (status === 'waiting') data.queue_count = 3
      if (status === 'failed') data.message = 'boom'
      if (status === 'done') data.files = state.files ?? defaultFiles()
      return sendJson(res, 200, { success: true, data })
    }

    if (url.pathname.startsWith('/files/')) {
      if (url.pathname === '/files/broken.wav') return sendText(res, 500, 'boom', 'text/plain')
      const body = url.pathname === '/files/vocal.wav' ? 'VOCAL-AUDIO' : 'INSTRUMENTAL-AUDIO'
      return sendText(res, 200, body, 'audio/wav')
    }

    if (url.pathname === '/api/app/separation_history') {
      if (state.history === 'html') return sendText(res, 200, '<html><body>login</body></html>', 'text/html')
      if (state.history === 'invalid') {
        return sendJson(res, 400, { success: false, message: 'incorrect credentials' })
      }
      return sendJson(res, 200, { success: true, data: [] })
    }

    return sendText(res, 404, 'not found', 'text/plain')
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  origin = `http://127.0.0.1:${port}`

  return {
    get origin() {
      return origin
    },
    state,
    /** 让下一次 separate() 用指定的结果文件列表。 */
    setFiles(files) {
      state.files = files
    },
    close() {
      return new Promise((resolve) => server.close(resolve))
    },
  }
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(text)
}

function sendText(res, status, body, type) {
  res.writeHead(status, { 'content-type': type })
  res.end(body)
}

/** 从 multipart 请求体里取出一个普通字段的值。 */
export function multipartPart(body, name) {
  const at = body.indexOf(`name="${name}"`)
  if (at < 0) return null
  const start = body.indexOf('\r\n\r\n', at)
  if (start < 0) return null
  const end = body.indexOf('\r\n--', start)
  if (end < 0) return null
  return body.slice(start + 4, end)
}

/** 从 multipart 请求体里取出文件字段的文件名。 */
export function multipartFileName(body, name = 'audiofile') {
  const match = new RegExp(`name="${name}"; filename="([^"]*)"`).exec(body)
  return match === null ? null : match[1]
}
