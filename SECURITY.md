# 安全说明

## 数据流向

- **会离开这台电脑的**：被分离的那一个音频文件。它以 multipart 上传到 `https://mvsep.com/api/separation/create`，由 MVSEP（第三方服务）在自己的服务器上处理。除此之外插件不上传任何东西。
- **不会离开的**：输出文件只写本地磁盘；插件不收集统计、不写入对话之外的日志、没有遥测。

## Token 存在哪儿

| 位置 | 谁写的 | 说明 |
| --- | --- | --- |
| 插件配置 `apiToken` | 用户手填 | 优先级最高，适合临时覆盖 |
| 环境变量 `MVSEP_API_TOKEN` | 用户自己导出 | 适合 CI 或不想落盘时用 |
| `~/.dsh/vocal-remover/token.json` | `vocal_set_token` | 写入时请求 `0600` 权限（Windows 上该位不生效，受用户目录 ACL 保护）；内容为 `{"api_token": "..."}` |
| `去人声工具\config.json` | 旧的命令行版本 | 只读复用，插件不写它 |

插件不会把 token 打印到对话里，`vocal_set_token` 的返回只给保存路径和校验结果。

## 已知边界

- MVSEP 侧的存储、保留与隐私政策由 MVSEP 决定（https://mvsep.com ），本插件无法约束。涉密或未公开的音频不要上传。
- 上传大小上限 100 MB、时长 10 分钟由免费账号限制决定；插件在上传前只校验扩展名和文件是否存在，真正的限制由服务端判定。
- 删除 token：删掉 `~/.dsh/vocal-remover/token.json`，或用 `vocal_set_token` 保存一个新 token 覆盖。

## 报告问题

安全问题请走仓库的 Security Advisory（私有），不要开公开 issue 贴 token 或音频样本。
