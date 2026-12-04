/**
 * 插件层测试：用假的 ctx 收集注册结果，再通过 mock MVSEP 走一遍工具执行。
 * 这里不加载真实的 dsh 宿主，所以 defineTool 会走 index.js 里的兜底实现。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, inject, name } from '../index.js'
import { tokenFilePath } from '../mvsep.js'
import { startMockMvsep } from './mock-mvsep.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

let tmpRoot
let mock
let audio
let tools
let remove
let setToken

before(async () => {
  tmpRoot = await mkdtemp(path.join(HERE, '.tmp-'))
  mock = await startMockMvsep()
  audio = path.join(tmpRoot, '晴天.mp3')
  await writeFile(audio, 'ID3fake-audio-bytes')

  tools = []
  await apply({ tools: { register: (tool) => tools.push(tool) } }, { apiToken: 'good', baseUrl: mock.origin })
  remove = tools.find((tool) => tool.name === 'vocal_remove')
  setToken = tools.find((tool) => tool.name === 'vocal_set_token')
})

after(async () => {
  await mock.close()
  await rm(tmpRoot, { recursive: true, force: true })
})

test('导出约定与工具注册', () => {
  assert.equal(name, 'vocal-remover')
  assert.deepEqual(inject, ['tools'])
  assert.deepEqual(tools.map((tool) => tool.name), ['vocal_remove', 'vocal_set_token'])
  assert.equal(typeof remove.execute, 'function')
  assert.equal(typeof remove.output.render, 'function')
})

test('vocal_remove 的参数与超时声明', () => {
  assert.deepEqual(remove.parameters.required, ['input'])
  assert.deepEqual(remove.parameters.properties.preset.enum, [
    'vocals-instrumental',
    'melband',
    'polarformer',
    '4-stems',
    'karaoke',
  ])
  assert.deepEqual(remove.parameters.properties.format.enum, ['wav', 'flac', 'mp3'])
  assert.equal(remove.parameters.properties.timeoutMinutes.type, 'integer')
  // 比工具内部默认的 30 分钟等待稍长，交给平台在更晚的时候兜底
  assert.equal(remove.timeoutMs, 35 * 60 * 1000)
  assert.deepEqual(setToken.parameters.required, ['token'])
})

test('vocal_remove 执行后返回绝对路径与 MB 数', async () => {
  mock.state.statuses = ['done']
  mock.state.polls = 0
  mock.setFiles(null)
  const outputDir = path.join(tmpRoot, 'plugin-out')

  const value = await remove.execute({ input: audio, outputDir }, { signal: undefined })
  assert.equal(value.input, path.resolve(audio))
  assert.equal(value.files.length, 2)
  for (const file of value.files) {
    assert.ok(path.isAbsolute(file.path))
    assert.ok(file.path.startsWith(outputDir))
    assert.equal(typeof file.megabytes, 'number')
  }
  const rendered = remove.output.render({}, value)
  assert.match(rendered[0].text, /已分离 晴天\.mp3/)
  assert.match(rendered[0].text, /共 2 个文件/)
})

test('timeoutMinutes 被夹在 1–60 之间', async () => {
  mock.state.statuses = ['done']
  mock.state.polls = 0
  // 传 0 时按 1 分钟处理：只要不抛错就说明没有把 0 当成"立刻超时"
  const value = await remove.execute(
    { input: audio, outputDir: path.join(tmpRoot, 'plugin-clamp'), timeoutMinutes: 0 },
    { signal: undefined },
  )
  assert.equal(value.files.length, 2)
})

test('vocal_set_token 先校验再保存，无效 token 不落盘', async () => {
  const home = path.join(tmpRoot, 'user-home')
  const snapshot = process.env.USERPROFILE
  const target = tokenFilePath(home)
  process.env.USERPROFILE = home
  try {
    mock.state.history = 'invalid'
    await assert.rejects(
      () => setToken.execute({ token: 'bad-token' }, { signal: undefined }),
      /Token 无效/,
    )
    await assert.rejects(() => stat(target), { code: 'ENOENT' })

    await assert.rejects(() => setToken.execute({ token: '   ' }, { signal: undefined }), /不能为空/)

    mock.state.history = 'ok'
    const value = await setToken.execute({ token: 'good-token' }, { signal: undefined })
    assert.equal(value.saved, true)
    assert.equal(value.verified, true)
    assert.equal(value.path, target)
    assert.equal(JSON.parse(await readFile(target, 'utf8')).api_token, 'good-token')
  } finally {
    mock.state.history = 'ok'
    if (snapshot === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = snapshot
  }
})
