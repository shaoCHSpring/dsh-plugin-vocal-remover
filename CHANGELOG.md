# 变更记录

## 1.0.0 — 2026-12-02

首个公开版本。

- `vocal_remove`：在对话里把一首歌交给 MVSEP 云端分离，下载全部结果并返回绝对路径。支持 `vocals-instrumental`（人声 + 伴奏）、`melband`、`polarformer`、`4-stems`、`karaoke` 五种方案，输出 `wav` / `flac` / `mp3`。
- `vocal_set_token`：保存 MVSEP API token 前先校验，无效 token 不落盘。
- token 解析顺序：插件配置 `apiToken` → `MVSEP_API_TOKEN` → `~/.dsh/vocal-remover/token.json` → 旧版命令行工具留下的 `config.json`。
- 零运行时依赖（只用 Node 标准库）；上传时文件名自动转 ASCII，避开 MVSEP 对非 ASCII 文件名的兼容问题。
- 错误路径给的是下一步：token 被拒指到 `/user-api`，失败建议换 preset，超时带上任务 hash 并说明会消耗额度，部分下载失败时列出已保存的文件。
- 18 条离线测试（本地 mock MVSEP，不联网），`node --test test/`。
