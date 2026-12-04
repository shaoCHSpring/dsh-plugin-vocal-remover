/**
 * MVSEP 云端分离客户端（纯 Node 标准库，不依赖任何第三方包）。
 * 只做三件事：建任务、轮询状态、下载结果；以及 token 的存取与校验。
 *
 * 协议来源：https://mvsep.com/en/full_api
 *   POST /api/separation/create   multipart: api_token, audiofile, sep_type, output_format
 *   GET  /api/separation/get      ?hash=<task hash>  → data.status / data.files[].url
 *   GET  /api/app/separation_history?api_token=&start=0&limit=1 → 校验 token
 */
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export const DEFAULT_API_BASE = 'https://mvsep.com'

/** 友好的分离方案名 → MVSEP sep_type。 */
export const SEP_PRESETS = {
  'vocals-instrumental': 40,
  'melband': 48,
  'polarformer': 123,
  '4-stems': 20,
  'karaoke': 49,
}

/** 输出格式名 → MVSEP output_format 编号。 */
export const OUTPUT_FORMATS = { mp3: 0, wav: 1, flac: 2, m4a: 3 }

const EXTENSIONS = { 0: '.mp3', 1: '.wav', 2: '.flac', 3: '.m4a' }

/** 音频扩展名白名单，用于校验输入。 */
const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.aif', '.wma'])

/** 免费额度上限（官方文档：10 分钟 / 100 MB）。 */
export const FREE_PLAN_MAX_BYTES = 100 * 1024 * 1024

/** 调用 MVSEP 失败（含 HTTP 状态和可读原因）。 */
export class SeparationError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'SeparationError'
    if (status !== undefined) this.status = status
  }
}

/** 插件自己的 token 文件：~/.dsh/vocal-remover/token.json */
export function tokenFilePath(home = homedir()) {
  return path.join(home, '.dsh', 'vocal-remover', 'token.json')
}

/** 插件自己的默认输出目录：~/.dsh/vocal-remover/output */
export function defaultOutputDir(home = homedir()) {
  return path.join(home, '.dsh', 'vocal-remover', 'output')
}

/** 与 python 版「去人声工具」共用的 token 文件（存在时自动复用）。 */
export const LEGACY_TOKEN_FILE = 'D:\\ds harness工作区\\去人声工具\\config.json'

/** 读取 JSON 文件，失败返回 null。 */
async function readJsonFile(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

/** 保存 token（0600 权限）。 */
export async function saveToken(token, home = homedir()) {
  const file = tokenFilePath(home)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ api_token: token }, null, 2), { encoding: 'utf8', mode: 0o600 })
  return file
}

/**
 * 按优先级解析 token：参数 > 环境变量 > 插件 token 文件 > python 版 config.json。
 * @returns {{token: string|null, source: string|null}}
 */
export async function resolveToken({ explicit, home = homedir(), legacyFile = LEGACY_TOKEN_FILE } = {}) {
  const fromExplicit = (explicit ?? '').trim()
  if (fromExplicit) return { token: fromExplicit, source: 'config' }
  const fromEnv = (process.env.MVSEP_API_TOKEN ?? '').trim()
  if (fromEnv) return { token: fromEnv, source: 'MVSEP_API_TOKEN' }
  const own = await readJsonFile(tokenFilePath(home))
  const ownToken = typeof own?.api_token === 'string' ? own.api_token.trim() : ''
  if (ownToken) return { token: ownToken, source: tokenFilePath(home) }
  const legacy = await readJsonFile(legacyFile)
  const legacyToken = typeof legacy?.api_token === 'string' ? legacy.api_token.trim() : ''
  if (legacyToken) return { token: legacyToken, source: legacyFile }
  return { token: null, source: null }
}

/** 读取响应体并解析 JSON；非 JSON 时抛出可读错误。 */
async function readJson(response) {
  const text = await response.text()
  try {
    return text.length === 0 ? {} : JSON.parse(text)
  } catch {
    const brief = text.replace(/\s+/g, ' ').slice(0, 200)
    throw new SeparationError(`MVSEP 返回了非 JSON 响应（HTTP ${response.status}）：${brief}`, response.status)
  }
}

/** 从各种可能的字段里提取错误说明。 */
function errorMessage(json, status) {
  if (typeof json?.message === 'string' && json.message) return json.message
  if (typeof json?.error === 'string' && json.error) return json.error
  if (Array.isArray(json?.errors) && json.errors.length > 0) return json.errors.join('; ')
  if (typeof json?.data?.message === 'string' && json.data.message) return json.data.message
  return `HTTP ${status}`
}

/** 文件名转 ASCII（MVSEP 对非 ASCII 文件名的兼容性不稳定）。 */
export function asciiFileName(filePath) {
  const base = path.basename(filePath)
  const ext = path.extname(base)
  const stem = base.slice(0, base.length - ext.length)
  const safe = stem
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return `${safe || 'audio'}${ext.toLowerCase()}`
}

/** 校验输入文件存在、可读、像音频。 */
export async function assertAudioFile(filePath) {
  const info = await stat(filePath).catch(() => null)
  if (info === null || !info.isFile()) throw new SeparationError(`找不到音频文件：${filePath}`)
  const ext = path.extname(filePath).toLowerCase()
  if (!AUDIO_EXTENSIONS.has(ext)) {
    throw new SeparationError(`不支持的音频扩展名：${ext || '(无扩展名)'}；支持 ${[...AUDIO_EXTENSIONS].join(' ')}`)
  }
  return { size: info.size }
}

/** fetch 包装：网络层失败时给用户看得懂的原因。 */
async function fetchOrThrow(url, init) {
  try {
    return await fetch(url, init)
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    const code = error?.cause?.code ?? error?.message ?? '网络错误'
    throw new SeparationError(`连不上 mvsep.com（${code}），可能需要代理或检查网络`)
  }
}

/** 判断一段错误文本是否属于 token 问题。 */
function looksLikeTokenProblem(text) {
  return /token|credential|unauthori[sz]ed|forbidden/i.test(text)
}

/** 创建分离任务，返回 task hash。 */
export async function createTask({ base = DEFAULT_API_BASE, token, filePath, sepType, outputFormat, signal }) {
  const bytes = await readFile(filePath)
  const form = new FormData()
  form.append('api_token', token)
  form.append('sep_type', String(sepType))
  form.append('output_format', String(outputFormat))
  form.append('audiofile', new Blob([bytes]), asciiFileName(filePath))
  const response = await fetchOrThrow(new URL('/api/separation/create', base), { method: 'POST', body: form, signal })
  const json = await readJson(response)
  if (!response.ok || json?.success === false) {
    const detail = errorMessage(json, response.status)
    if (looksLikeTokenProblem(detail) || response.status === 401 || response.status === 403) {
      throw new SeparationError(
        `MVSEP 拒绝了这个 token（可能已被重置）：${detail}。请到 https://mvsep.com/user-api 重新复制，再让我用 vocal_set_token 保存。`,
        response.status,
      )
    }
    throw new SeparationError(`创建分离任务失败：${detail}`, response.status)
  }
  const hash = json?.data?.hash ?? json?.hash
  if (typeof hash !== 'string' || hash.length === 0) {
    throw new SeparationError('MVSEP 没有返回任务 hash', response.status)
  }
  return hash
}

/** 查询任务状态。 */
export async function getTask({ base = DEFAULT_API_BASE, hash, signal }) {
  const url = new URL('/api/separation/get', base)
  url.searchParams.set('hash', hash)
  const response = await fetchOrThrow(url, { signal })
  const json = await readJson(response)
  if (!response.ok || json?.success === false) {
    throw new SeparationError(`查询任务失败：${errorMessage(json, response.status)}`, response.status)
  }
  return json?.data ?? {}
}

/** 可取消的等待。 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(new SeparationError('已取消'))
    }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/** 轮询直到任务完成，返回 MVSEP 给的文件列表。 */
export async function waitForTask({ base, hash, signal, intervalMs = 5000, timeoutMs = 30 * 60 * 1000, onStatus }) {
  const deadline = Date.now() + timeoutMs
  let previous
  for (;;) {
    const data = await getTask({ base, hash, signal })
    const status = typeof data.status === 'string' ? data.status : 'unknown'
    if (status !== previous) {
      onStatus?.({ status, queueCount: data.queue_count, message: data.message })
      previous = status
    }
    if (status === 'done') {
      const files = Array.isArray(data.files) ? data.files : []
      if (files.length === 0) throw new SeparationError('分离完成但 MVSEP 没有返回文件')
      return files
    }
    if (status === 'failed') {
      const reason = data.message ?? 'MVSEP 未说明原因'
      throw new SeparationError(
        `分离失败：${reason}。可以换 preset（melband / polarformer）或用 4-stems 重试；如果同一个文件反复失败，先确认音频能正常播放。`,
      )
    }
    if (status === 'not_found') throw new SeparationError('MVSEP 找不到这个任务（服务端可能已清理或临时故障），请重跑一次。')
    if (Date.now() > deadline) {
      throw new SeparationError(
        `等待超时（${Math.round(timeoutMs / 60000)} 分钟）：任务仍在 MVSEP 队列里（hash ${hash}），可以到 mvsep.com 的分离历史查看结果；本次已计入每日额度，再跑会新建一个任务。`,
      )
    }
    await sleep(intervalMs, signal)
  }
}

/** 把结果文件里的 URL 归一化。 */
export function fileUrl(entry) {
  if (typeof entry === 'string') return entry
  if (entry && typeof entry === 'object') return entry.url ?? entry.download_url ?? null
  return null
}

/** 从 MVSEP 返回的文件名推断中文标签。 */
const LABEL_RULES = [
  [/instrumental|karaoke|no.?vocal|minus/i, '伴奏'],
  [/backing|harmon/i, '和声'],
  [/lead.?vocal|main.?vocal|vocal/i, '人声'],
  [/drum/i, '鼓'],
  [/bass/i, '贝斯'],
  [/piano/i, '钢琴'],
  [/guitar/i, '吉他'],
  [/other|music/i, '其它'],
  [/speech|vocal/i, '人声'],
]

export function labelFor(entry, index, total) {
  const name = typeof entry === 'string' ? entry : entry?.filename ?? entry?.name ?? ''
  const base = path.basename(String(name))
  for (const [pattern, label] of LABEL_RULES) {
    if (pattern.test(base)) return label
  }
  if (total === 2) return index === 0 ? '人声' : '伴奏'
  return `音轨${index + 1}`
}

/** 写入文件，重名时自动追加 _2/_3。 */
async function uniquePath(dir, stem, ext) {
  for (let attempt = 1; ; attempt++) {
    const candidate = path.join(dir, `${stem}${attempt === 1 ? '' : `_${attempt}`}${ext}`)
    const exists = await stat(candidate).then(() => true, () => false)
    if (!exists) return candidate
  }
}

/** 下载一个结果文件到 outputDir。 */
export async function downloadFile({ url, outputDir, stem, extension, signal }) {
  const response = await fetchOrThrow(url, { signal })
  if (!response.ok) throw new SeparationError(`下载失败：HTTP ${response.status}`, response.status)
  const bytes = Buffer.from(await response.arrayBuffer())
  await mkdir(outputDir, { recursive: true })
  const target = await uniquePath(outputDir, stem, extension)
  await writeFile(target, bytes)
  return { path: target, bytes: bytes.length }
}

/**
 * 端到端：上传 → 等待 → 下载。
 * @returns {Promise<{files: Array<{label: string, path: string, bytes: number}>, elapsedSeconds: number}>}
 */
export async function separate({
  input,
  token,
  base = DEFAULT_API_BASE,
  preset = 'vocals-instrumental',
  format = 'wav',
  outputDir,
  intervalMs = 5000,
  timeoutMs = 30 * 60 * 1000,
  signal,
  onStatus,
}) {
  const sepType = SEP_PRESETS[preset]
  if (sepType === undefined) throw new SeparationError(`未知的分离方案：${preset}`)
  const outputFormat = OUTPUT_FORMATS[format]
  if (outputFormat === undefined) throw new SeparationError(`未知的输出格式：${format}`)

  const started = Date.now()
  await assertAudioFile(input)
  const hash = await createTask({ base, token, filePath: input, sepType, outputFormat, signal })
  const entries = await waitForTask({ base, hash, signal, intervalMs, timeoutMs, onStatus })

  const dir = outputDir ?? defaultOutputDir()
  const extension = EXTENSIONS[outputFormat]
  const stem = path.basename(input, path.extname(input))
  const files = []
  const failures = []
  for (const [index, entry] of entries.entries()) {
    const label = labelFor(entry, index, entries.length)
    const url = fileUrl(entry)
    if (url === null) {
      failures.push({ label, reason: '结果里没有下载地址' })
      continue
    }
    try {
      const saved = await downloadFile({ url, outputDir: dir, stem: `${stem}_${label}`, extension, signal })
      files.push({ label, ...saved })
    } catch (error) {
      failures.push({ label, reason: error.message })
    }
  }
  if (failures.length > 0) {
    const saved = files.length > 0 ? files.map((file) => file.path).join('、') : '（无）'
    const failed = failures.map((item) => `${item.label}（${item.reason}）`).join('、')
    throw new SeparationError(`部分结果下载失败：${failed}。已保存：${saved}。`)
  }
  return { files, elapsedSeconds: Math.round((Date.now() - started) / 1000) }
}

/**
 * 校验 token 是否可用。
 * @returns {Promise<{ok: boolean, message: string}>} ok=false 时 message 说明原因。
 */
export async function probeToken({ base = DEFAULT_API_BASE, token, signal }) {
  const url = new URL('/api/app/separation_history', base)
  url.searchParams.set('api_token', token)
  url.searchParams.set('start', '0')
  url.searchParams.set('limit', '1')
  let response
  try {
    response = await fetch(url, { signal })
  } catch (error) {
    throw new SeparationError(`连不上 MVSEP：${error.message}（可能需要代理）`)
  }
  // 只有明确 success=true 才算验证通过；代理/登录页返回的 200 HTML 不能当成"有效"。
  const json = await readJson(response).catch(() => null)
  if (json !== null && json?.success === true) return { ok: true, message: 'Token 有效' }
  if (json === null) {
    return { ok: false, message: `无法确认 Token：MVSEP 返回的不是 API 响应（HTTP ${response.status}，可能被代理或登录页拦截）` }
  }
  const low = JSON.stringify(json).toLowerCase()
  if (low.includes('credential') || low.includes('invalid token') || response.status === 401 || response.status === 403) {
    return { ok: false, message: `Token 无效：${errorMessage(json, response.status)}` }
  }
  return { ok: false, message: `无法确认 Token：${errorMessage(json, response.status)}` }
}

