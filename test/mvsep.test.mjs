/**
 * mvsep.js 的单元测试 + 全链路测试（沙箱：本地 mock 服务，不碰真实 mvsep.com）。
 * 运行：node --test test/
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  SEP_PRESETS,
  assertAudioFile,
  asciiFileName,
  createTask,
  fileUrl,
  labelFor,
  probeToken,
  resolveToken,
  saveToken,
  separate,
  tokenFilePath,
} from '../mvsep.js'
import { multipartFileName, multipartPart, startMockMvsep } from './mock-mvsep.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

let tmpRoot
let mock
let audio

before(async () => {
  tmpRoot = await mkdtemp(path.join(HERE, '.tmp-'))
  mock = await startMockMvsep()
  audio = path.join(tmpRoot, '晴天.mp3')
  await writeFile(audio, 'ID3fake-audio-bytes')
})

after(async () => {
  await mock.close()
  await rm(tmpRoot, { recursive: true, force: true })
})

test('asciiFileName 把中文名换成 ASCII 占位并保留扩展名', () => {
  assert.equal(asciiFileName('D:\\音乐\\晴天.MP3'), 'audio.mp3')
  assert.equal(asciiFileName('/home/u/song (1).wav'), 'song_1.wav')
  assert.equal(asciiFileName('plain.flac'), 'plain.flac')
})

test('labelFor 按文件名推断中文标签', () => {
  assert.equal(labelFor('out/instrumental.wav', 0, 2), '伴奏')
  assert.equal(labelFor({ filename: 'vocals.wav' }, 0, 2), '人声')
  assert.equal(labelFor({ filename: 'backing_vocals.wav' }, 1, 2), '和声')
  assert.equal(labelFor({ filename: 'drums.wav' }, 2, 4), '鼓')
  assert.equal(labelFor({ filename: 'bass.wav' }, 3, 4), '贝斯')
  assert.equal(labelFor({ filename: 'mystery.bin' }, 0, 2), '人声')
  assert.equal(labelFor({ filename: 'mystery.bin' }, 1, 2), '伴奏')
  assert.equal(labelFor({ filename: 'mystery.bin' }, 2, 4), '音轨3')
})

test('fileUrl 兼容字符串与常见字段名', () => {
  assert.equal(fileUrl('http://x/a.wav'), 'http://x/a.wav')
  assert.equal(fileUrl({ url: 'u' }), 'u')
  assert.equal(fileUrl({ download_url: 'd' }), 'd')
  assert.equal(fileUrl({}), null)
  assert.equal(fileUrl(null), null)
})

test('assertAudioFile 校验存在性与扩展名', async () => {
  assert.deepEqual(await assertAudioFile(audio), { size: 19 })
  await assert.rejects(() => assertAudioFile(path.join(tmpRoot, 'missing.mp3')), /找不到音频文件/)
  const notes = path.join(tmpRoot, 'notes.txt')
  await writeFile(notes, 'x')
  await assert.rejects(() => assertAudioFile(notes), /不支持的音频扩展名/)
})

test('resolveToken 优先级：参数 > 环境变量 > token 文件 > 旧版 config', async () => {
  const home = path.join(tmpRoot, 'home-priority')
  const legacy = path.join(tmpRoot, 'legacy.json')
  const snapshot = process.env.MVSEP_API_TOKEN
  try {
    delete process.env.MVSEP_API_TOKEN
    assert.deepEqual(await resolveToken({ home, legacyFile: legacy }), { token: null, source: null })

    await writeFile(legacy, JSON.stringify({ api_token: 'legacy-token' }))
    assert.deepEqual(await resolveToken({ home, legacyFile: legacy }), {
      token: 'legacy-token',
      source: legacy,
    })

    const saved = await saveToken('file-token', home)
    assert.equal(saved, tokenFilePath(home))
    assert.deepEqual(await resolveToken({ home, legacyFile: legacy }), {
      token: 'file-token',
      source: tokenFilePath(home),
    })

    process.env.MVSEP_API_TOKEN = 'env-token'
    assert.deepEqual(await resolveToken({ home, legacyFile: legacy }), {
      token: 'env-token',
      source: 'MVSEP_API_TOKEN',
    })
    assert.deepEqual(await resolveToken({ explicit: ' config-token ', home, legacyFile: legacy }), {
      token: 'config-token',
      source: 'config',
    })
  } finally {
    if (snapshot === undefined) delete process.env.MVSEP_API_TOKEN
    else process.env.MVSEP_API_TOKEN = snapshot
  }
})

test('createTask 上传 multipart 字段，文件名转 ASCII，返回 hash', async () => {
  const hash = await createTask({
    base: mock.origin,
    token: 'tok-123',
    filePath: audio,
    sepType: SEP_PRESETS['vocals-instrumental'],
    outputFormat: 1,
  })
  assert.equal(hash, 'mock-hash')
  const body = mock.state.createBody
  assert.equal(multipartPart(body, 'api_token'), 'tok-123')
  assert.equal(multipartPart(body, 'sep_type'), '40')
  assert.equal(multipartPart(body, 'output_format'), '1')
  assert.equal(multipartFileName(body), 'audio.mp3')
})

test('createTask 遇到 401 时给出 token 失效的指引', async () => {
  mock.state.createStatus = 401
  mock.state.createResponse = { success: false, errors: ['invalid token'] }
  try {
    await assert.rejects(
      () =>
        createTask({
          base: mock.origin,
          token: 'bad',
          filePath: audio,
          sepType: SEP_PRESETS['vocals-instrumental'],
          outputFormat: 1,
        }),
      /拒绝了这个 token[\s\S]*mvsep\.com\/user-api/,
    )
  } finally {
    mock.state.createStatus = 200
    mock.state.createResponse = { success: true, data: { hash: 'mock-hash' } }
  }
})

test('probeToken 只在 success=true 时判定有效', async () => {
  mock.state.history = 'ok'
  assert.deepEqual(await probeToken({ base: mock.origin, token: 'good' }), {
    ok: true,
    message: 'Token 有效',
  })

  mock.state.history = 'invalid'
  const invalid = await probeToken({ base: mock.origin, token: 'bad' })
  assert.equal(invalid.ok, false)
  assert.match(invalid.message, /^Token 无效/)

  // 200 的 HTML（登录页 / 代理页）不能当成有效
  mock.state.history = 'html'
  const html = await probeToken({ base: mock.origin, token: 'x' })
  assert.equal(html.ok, false)
  assert.match(html.message, /不是 API 响应/)

  mock.state.history = 'ok'
})

test('separate 全链路：排队 → 完成 → 下载并命名', async () => {
  mock.state.statuses = ['waiting', 'processing', 'done']
  mock.state.polls = 0
  mock.setFiles(null)
  const outputDir = path.join(tmpRoot, 'out-e2e')

  const seen = []
  const result = await separate({
    input: audio,
    token: 'tok',
    base: mock.origin,
    preset: 'vocals-instrumental',
    format: 'wav',
    outputDir,
    intervalMs: 1,
    onStatus: ({ status }) => seen.push(status),
  })

  assert.deepEqual(seen, ['waiting', 'processing', 'done'])
  assert.deepEqual([...result.files.map((file) => path.basename(file.path))].sort(), [
    '晴天_人声.wav',
    '晴天_伴奏.wav',
  ])
  assert.ok(result.elapsedSeconds >= 0)
  const vocal = result.files.find((file) => file.label === '人声')
  assert.equal(await readFile(vocal.path, 'utf8'), 'VOCAL-AUDIO')

  // 同一个目录再跑一次：重名不覆盖，自动加 _2
  mock.state.polls = 0
  const again = await separate({
    input: audio,
    token: 'tok',
    base: mock.origin,
    preset: 'vocals-instrumental',
    format: 'wav',
    outputDir,
    intervalMs: 1,
  })
  assert.ok(again.files.some((file) => path.basename(file.path) === '晴天_人声_2.wav'))
})

test('separate 在 failed 时说明下一步怎么做', async () => {
  mock.state.statuses = ['failed']
  mock.state.polls = 0
  await assert.rejects(
    () =>
      separate({
        input: audio,
        token: 'tok',
        base: mock.origin,
        outputDir: path.join(tmpRoot, 'out-failed'),
        intervalMs: 1,
      }),
    /分离失败：boom[\s\S]*换 preset/,
  )
})

test('separate 等待超时会带上 hash 与额度提醒', async () => {
  mock.state.statuses = ['processing']
  mock.state.polls = 0
  await assert.rejects(
    () =>
      separate({
        input: audio,
        token: 'tok',
        base: mock.origin,
        outputDir: path.join(tmpRoot, 'out-timeout'),
        intervalMs: 5,
        timeoutMs: 40,
      }),
    /等待超时[\s\S]*mock-hash[\s\S]*额度/,
  )
})

test('separate 部分下载失败时报告已保存的文件', async () => {
  mock.state.statuses = ['done']
  mock.state.polls = 0
  mock.setFiles([
    { filename: 'vocals.wav', url: `${mock.origin}/files/vocal.wav` },
    { filename: 'instrumental.wav', url: `${mock.origin}/files/broken.wav` },
  ])
  try {
    await assert.rejects(
      () =>
        separate({
          input: audio,
          token: 'tok',
          base: mock.origin,
          outputDir: path.join(tmpRoot, 'out-partial'),
          intervalMs: 1,
        }),
      /部分结果下载失败[\s\S]*已保存/,
    )
  } finally {
    mock.setFiles(null)
  }
})

test('未知 preset / format 直接报错，不发请求', async () => {
  await assert.rejects(() => separate({ input: audio, token: 't', preset: 'nope' }), /未知的分离方案/)
  await assert.rejects(() => separate({ input: audio, token: 't', format: 'ogg' }), /未知的输出格式/)
})
