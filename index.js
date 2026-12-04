/**
 * DSH 插件：在对话里直接去人声 / 分轨。
 * 注册两个工具：vocal_remove（跑一次分离）、vocal_set_token（保存 MVSEP token）。
 */
import path from 'node:path'
import {
  DEFAULT_API_BASE,
  SEP_PRESETS,
  defaultOutputDir,
  probeToken,
  resolveToken,
  saveToken,
  separate,
} from './mvsep.js'

export const name = 'vocal-remover'
export const inject = ['tools']

/**
 * 作者侧 schema DSL → 原始 JSON Schema 的极简实现，仅在拿不到
 * @deepseek-ai/dsh-tools 时兜底（正常情况走官方 defineTool）。
 */
function compileSchema(spec) {
  if (spec.type === 'object') {
    const properties = {}
    const required = []
    for (const [key, value] of Object.entries(spec.properties ?? {})) {
      properties[key] = compileSchema(value)
      if (value.required === true) required.push(key)
    }
    const node = { type: 'object', additionalProperties: spec.additionalProperties === true, properties }
    if (required.length > 0) node.required = required
    if (spec.description) node.description = spec.description
    return node
  }
  if (spec.type === 'array') {
    const node = { type: 'array' }
    if (spec.items) node.items = compileSchema(spec.items)
    if (spec.description) node.description = spec.description
    return node
  }
  const node = { type: spec.type }
  if (spec.enum) node.enum = [...spec.enum]
  if (spec.description) node.description = spec.description
  return node
}

function compileParameters(parameters) {
  const required = Object.entries(parameters)
    .filter(([, value]) => value.required === true)
    .map(([key]) => key)
  const node = { type: 'object', properties: {} }
  for (const [key, value] of Object.entries(parameters)) {
    node.properties[key] = compileSchema({ ...value, required: undefined })
  }
  if (required.length > 0) node.required = required
  return node
}

function fallbackDefineTool(options) {
  return {
    name: options.name,
    description: options.description,
    parameters: compileParameters(options.parameters),
    output: { schema: compileSchema(options.output.schema), render: options.output.render },
    execute: options.execute,
  }
}

/** 给工具声明一个上限（毫秒），让平台的调用超时策略比工具自己的等待稍后触发。 */
function withTimeout(tool, timeoutMs) {
  return { ...tool, timeoutMs }
}

let defineTool = fallbackDefineTool
try {
  const tools = await import('@deepseek-ai/dsh-tools')
  if (typeof tools.defineTool === 'function') defineTool = tools.defineTool
} catch {
  // 插件目录不在 dsh 的解析范围内时用兜底实现，保证工具仍可注册。
}

const PRESET_NAMES = Object.keys(SEP_PRESETS)
const FORMAT_NAMES = ['wav', 'flac', 'mp3']

const REMOVE_DESCRIPTION = [
  'Remove vocals from a song, or split it into stems, with the MVSEP cloud service: upload the file, wait for the cloud queue, download every result, and return absolute paths.',
  'Use it when the user wants a karaoke or instrumental backing track, an isolated vocal, an acapella, or separate drum/bass/other parts.',
  'The audio is uploaded to mvsep.com, and a saved MVSEP API token is required: when this reports a missing or rejected token, ask the user for the token from https://mvsep.com/user-api and save it with vocal_set_token.',
  'Free MVSEP accounts allow 50 separations per day and one task at a time, so a call can sit in the queue for several minutes.',
  'Ask the user before retrying after a timeout: every run creates a new cloud task and consumes quota.',
].join(' ')

const REMOVE_PARAMETERS = {
  input: {
    type: 'string',
    required: true,
    description:
      'Absolute Windows path of the audio file to separate (wav, mp3, flac, m4a, ogg, aac, opus, aiff). The free MVSEP plan rejects files over 100 MB or longer than 10 minutes.',
  },
  preset: {
    type: 'string',
    enum: PRESET_NAMES,
    description:
      'Which separation to run. vocals-instrumental (default) removes vocals and returns 人声 + 伴奏 — use it whenever the user says 去人声/去原唱/做伴奏/要卡拉OK伴奏. karaoke splits lead vocal from backing vocals (it is not a backing track). 4-stems returns vocals/drums/bass/other. melband and polarformer are alternative vocal models: pick one only when the user asks for another model or is unhappy with the default result.',
  },
  format: {
    type: 'string',
    enum: FORMAT_NAMES,
    description: 'Output format: wav (default, 16-bit lossless, plays everywhere), flac (smaller lossless), mp3 (320 kbps).',
  },
  outputDir: {
    type: 'string',
    description: `Absolute directory that receives the results. Omit to use ${defaultOutputDir()}.`,
  },
  timeoutMinutes: {
    type: 'integer',
    description:
      'Minutes to wait for the MVSEP queue, 1-60 (default 30). A timeout does not cancel the cloud task and does not refund the daily quota, and running again creates a second task.',
  },
}

const REMOVE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    files: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          label: { type: 'string', required: true },
          path: { type: 'string', required: true },
          megabytes: { type: 'number', required: true },
        },
      },
    },
    input: { type: 'string', required: true },
    elapsedSeconds: { type: 'integer', required: true },
  },
}

function renderRemoval(args, value) {
  const lines = value.files.map((file) => `- ${file.label}：${file.path}（${file.megabytes} MB）`)
  return [
    {
      type: 'text',
      text: `已分离 ${path.basename(value.input)}，用时 ${value.elapsedSeconds} 秒，共 ${value.files.length} 个文件：\n${lines.join('\n')}`,
    },
  ]
}

const SET_TOKEN_DESCRIPTION = [
  'Save and verify the MVSEP API token used by vocal_remove.',
  'Call it once the user provides their token from https://mvsep.com/user-api; the token is checked against MVSEP before it is stored, and an invalid token is not saved.',
  'An environment variable MVSEP_API_TOKEN or an existing token file keeps working without this call.',
].join(' ')

const SET_TOKEN_PARAMETERS = {
  token: {
    type: 'string',
    required: true,
    description: 'MVSEP API token, copied from https://mvsep.com/user-api. It is stored locally and never echoed back.',
  },
}

const SET_TOKEN_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    saved: { type: 'boolean', required: true },
    path: { type: 'string', required: true },
    verified: { type: 'boolean', required: true },
    message: { type: 'string', required: true },
  },
}

/**
 * 注册去人声工具。
 * @param ctx - 携带 tools 服务的插件上下文。
 * @param config - 插件配置（apiToken/baseUrl/outputDir/legacyTokenFile）。
 */
export async function apply(ctx, config) {
  const settings = config ?? {}
  const base = typeof settings.baseUrl === 'string' && settings.baseUrl ? settings.baseUrl : DEFAULT_API_BASE
  const configuredOutput = typeof settings.outputDir === 'string' && settings.outputDir ? settings.outputDir : undefined

  async function tokenFor() {
    const resolved = await resolveToken({
      explicit: settings.apiToken,
      legacyFile: settings.legacyTokenFile,
    })
    if (resolved.token === null) {
      throw new Error(
        '还没有配置 MVSEP API Token。请先到 https://mvsep.com/register 免费注册（邮箱验证一下），再从 https://mvsep.com/user-api 复制 token 发给我，我用 vocal_set_token 保存并验证。',
      )
    }
    return resolved.token
  }

  ctx.tools.register(
    withTimeout(
      defineTool({
        name: 'vocal_remove',
        description: REMOVE_DESCRIPTION,
        parameters: REMOVE_PARAMETERS,
        output: { schema: REMOVE_OUTPUT_SCHEMA, render: renderRemoval },
        async execute(args, exec) {
          const input = path.resolve(args.input)
          const token = await tokenFor()
          const timeoutMinutes = Math.min(60, Math.max(1, args.timeoutMinutes ?? 30))
          try {
            const result = await separate({
              input,
              token,
              base,
              preset: args.preset ?? 'vocals-instrumental',
              format: args.format ?? 'wav',
              outputDir: args.outputDir !== undefined ? path.resolve(args.outputDir) : configuredOutput,
              timeoutMs: timeoutMinutes * 60 * 1000,
              signal: exec.signal,
            })
            return {
              input,
              elapsedSeconds: result.elapsedSeconds,
              files: result.files.map((file) => ({
                label: file.label,
                path: file.path,
                megabytes: Math.round((file.bytes / 1024 / 1024) * 10) / 10,
              })),
            }
          } catch (error) {
            if (error?.name === 'AbortError' || exec.signal?.aborted === true) {
              throw new Error('已取消分离。云端任务可能还在跑，本次已计入每日额度。')
            }
            throw error
          }
        },
      }),
      35 * 60 * 1000,
    ),
  )

  ctx.tools.register(
    defineTool({
      name: 'vocal_set_token',
      description: SET_TOKEN_DESCRIPTION,
      parameters: SET_TOKEN_PARAMETERS,
      output: { schema: SET_TOKEN_OUTPUT_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.message }] },
      async execute(args, exec) {
        const token = args.token.trim()
        if (token.length === 0) throw new Error('Token 不能为空')
        let probe
        try {
          probe = await probeToken({ base, token, signal: exec.signal })
        } catch (error) {
          probe = { ok: false, message: `${error.message}（网络不通，先按格式保存）` }
        }
        if (probe.ok !== true && probe.message.startsWith('Token 无效')) {
          throw new Error(`${probe.message}。请到 https://mvsep.com/user-api 重新复制（页面上的 token 可以重置），再发给我。`)
        }
        const file = await saveToken(token)
        const verified = probe.ok === true
        return {
          saved: true,
          path: file,
          verified,
          message: verified
            ? `Token 已验证并保存：${file}。现在可以直接说"把某首歌去掉人声"。`
            : `Token 已保存到 ${file}，但验证没完成：${probe.message}。下次分离时如果提示 token 被拒，再来重新保存一次。`,
        }
      },
    }),
  )
}
