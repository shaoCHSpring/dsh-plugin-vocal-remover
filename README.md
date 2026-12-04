# 去人声与分轨（DSH 插件）

在对话里说一句"把这首歌去掉人声"，Agent 就会调用 MVSEP 云端接口跑完分离，把文件存到本地并把路径回给你。不用开命令行。

两件事先说清楚：

- **要一个 MVSEP 账号**（免费注册），插件靠它的 API token 干活。
- **音频会上传到 mvsep.com**（第三方服务），只在上传那一瞬间离开这台电脑；结果文件只存在本地。细节见 [SECURITY.md](SECURITY.md)。

## 第一次用，四步

1. 免费注册：https://mvsep.com/register （需要邮箱验证）
2. 打开 https://mvsep.com/user-api ，复制页面上的 API Token
3. 在对话里说："我的 MVSEP token 是 xxx，帮我存一下" —— Agent 会调用 `vocal_set_token`，先验证再保存
4. 之后直接说："把 `D:\音乐\晴天.mp3` 去掉人声"

拿到音频绝对路径的快捷办法：在资源管理器里按住 Shift 右键文件 →「复制文件地址」。

产物默认落在 `C:\Users\<你>\.dsh\vocal-remover\output\`，例如 `晴天_人声.wav`、`晴天_伴奏.wav`（重名自动加 `_2`）。

## 两个工具

| 工具 | 作用 |
| --- | --- |
| `vocal_remove` | 上传一首歌，等云端分离完，下载全部结果并返回绝对路径 |
| `vocal_set_token` | 验证并保存 MVSEP token（保存到 `~/.dsh/vocal-remover/token.json`） |

`vocal_remove` 参数：

- `input`：音频绝对路径（wav / mp3 / flac / m4a / ogg / aac / opus / aiff）
- `preset`：
  - `vocals-instrumental`（默认）：人声 + 伴奏，日常"去人声"就用它
  - `karaoke`：主唱 + 和声（不是伴奏）
  - `4-stems`：人声 / 鼓 / 贝斯 / 其它
  - `melband`、`polarformer`：另外两个人声模型，默认效果不满意时再换
- `format`：`wav`（默认，16-bit 无损）、`flac`（体积小的无损）、`mp3`（320 kbps）
- `outputDir`：可选，落盘目录
- `timeoutMinutes`：等待超时，1–60，默认 30

## Token 从哪儿来（优先级从高到低）

1. 插件配置里的 `apiToken`
2. 环境变量 `MVSEP_API_TOKEN`
3. `vocal_set_token` 保存的 `~/.dsh/vocal-remover/token.json`
4. 旧版命令行工具留下的 `D:\ds harness工作区\去人声工具\config.json`（存在时自动复用）

也就是说，之前用 `去人声.cmd --save-token` 存过 token 的话，插件能直接接着用，不用再配一次。

## 额度与限制（免费账号）

- 每天 50 次分离，同一时间只能跑 1 个任务
- 单首音频不超过 10 分钟、文件不超过 100 MB；超了 MVSEP 会直接拒绝，任务不会开始
- 输出用 `wav` / `flac` / `mp3` 三种 16-bit 格式；32/24 位和部分高级模型要 Premium
- 排队时工具会一直等（默认 30 分钟）。**超时不会取消云端任务，也不退额度**，再跑一次会新建任务、再扣一次，所以超时后先问一句再重试

## 排错

| 提示 | 怎么办 |
| --- | --- |
| 还没有配置 MVSEP API Token | 走上面第 1–3 步 |
| MVSEP 拒绝了这个 token | 到 https://mvsep.com/user-api 重新复制（页面上的 token 可以重置），再让 Agent 保存 |
| 连不上 mvsep.com | 这台机器需要代理才能访问外网，挂上代理再试 |
| 等待超时 | 到 mvsep.com 的分离历史按 hash 看结果；或调大 `timeoutMinutes` 重跑（会新建任务） |
| 分离失败 | 换 `preset`（`melband` / `polarformer`）或改用 `4-stems`；同一个文件反复失败就先确认音频能正常播放 |
| 效果不满意 | 换 `preset`，或用 `4-stems` 拆完再挑；人声残留多时 `polarformer` 通常更狠 |

## 安装

三种装法，选一个：

1. **插件市场**（最省事）：设置 → 插件 → 发现，搜「去人声与分轨」，点安装
2. **npm**：让 Agent 用 `plugin_manager` 装，target 传 `dsh-plugin-vocal-remover@1.0.0`
3. **本地目录**：`git clone` 或下载解压后，target 传目录绝对路径，例如 `D:\dsh-plugin-vocal-remover`

装完在插件页能看到「去人声与分轨」，启用即可。**改了插件代码要重启 DSH 才生效**——host 插件没有热重载，只有前端 bundle 有。

## 开发与测试

纯 Node 标准库实现（`mvsep.js` + `index.js`），没有依赖，不用 `npm install`。

- 跑测试：`npm test`（即 `node --test test/mvsep.test.mjs test/plugin.test.mjs`，18 条，全部对着本地 mock 的 MVSEP 服务，不联网、不消耗额度）
- 沙箱里 `node --test` 会因为拉起子进程被拒而报 `spawn EPERM`，改用 `npm run test:sandbox`（加 `--test-isolation=none`，单进程跑）
- 分工：`mvsep.js` 是 MVSEP 客户端（建任务 / 轮询 / 下载 / token 存取与校验），`index.js` 只负责注册工具、校验参数、把错误翻成用户能看懂的话

上传时文件名会自动转成 ASCII，避开 MVSEP 对中文文件名的兼容问题。

## 许可证

MIT，见 [LICENSE](LICENSE)。
