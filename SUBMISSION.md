# 上架清单（发布到 GitHub / npm / 插件市场）

这份文件是给你自己用的操作单，不随 npm 包发布（`files` 白名单里没有它）。

## 0. 发布前自查

```powershell
node --test test/          # 18 条应全绿
npm pack --dry-run         # 看包内容：只应包含 index.js mvsep.js icon.svg locale/ cordis.patch.yml README.md LICENSE CHANGELOG.md
```

`package.json` 里 `private` 必须删掉（否则 `npm publish` 直接拒绝），`version` 每次发布都要变。

## 1. 推到 GitHub

仓库（`shaoCHSpring/dsh-plugin-vocal-remover`）已经建好并推过一次，日常更新只需要：

```powershell
cd "D:\ds harness工作区\dsh-plugin-vocal-remover"
git add -A
git commit -m "fix: ..."
git push
```

> ⚠️ 推 `.github/workflows/*` 需要 token 带 `workflow` 权限，否则 GitHub 直接拒绝（`refusing to allow an OAuth App to create or update workflow`）。用 `gh auth refresh -s workflow` 授权后重推即可。本仓库的 `ci.yml` 目前就是因为这个限制还没进主分支（本地工作区里留着，`git status` 会显示未跟踪）。

如果是换账号重新建仓：

```powershell
git remote set-url origin https://github.com/<你的用户名>/dsh-plugin-vocal-remover.git
git push -u origin main
```

仓库地址（`package.json` 的 `repository`/`homepage`/`bugs` 已按 `shaoCHSpring` 填好，换账号时同步改这三处）：

```json
"repository": { "type": "git", "url": "git+https://github.com/<你的用户名>/dsh-plugin-vocal-remover.git" },
"homepage": "https://github.com/<你的用户名>/dsh-plugin-vocal-remover#readme",
"bugs": { "url": "https://github.com/<你的用户名>/dsh-plugin-vocal-remover/issues" }
```

## 2. 发到 npm（强烈建议）

```powershell
npm login
npm publish --access public
```

包名 `dsh-plugin-vocal-remover` 在 npm 上如果已被占用，就改成带 scope 的 `@<你的用户名>/dsh-plugin-vocal-remover`（同时改 `package.json` 的 `name` 和 `cordis.patch.yml` 里的 `name`）。

发 npm 的意义：市场对 npm 条目的更新检测是"比版本号"，对仅 GitHub 的条目只能比 commit，前者更稳、装起来也快。

## 3. 进插件市场（目录 PR）

市场（`dshmarket`）的列表来自精选目录 **awesome-dsh-plugin**，不是 npm 也不是本站自动抓取：

1. Fork → 打开 https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
2. 按仓库首页说明，在插件列表里**加一条**（照抄相邻条目的格式），字段通常包含：
   - `name`：`dsh-plugin-vocal-remover`
   - `url`：`https://github.com/<你的用户名>/dsh-plugin-vocal-remover`（目录只收 GitHub 仓库地址）
   - `npm`：`dsh-plugin-vocal-remover`（有就填，没有可留空，但装了会慢一点）
   - `description`：中英各一句（见下面草稿）
3. 提 PR，标题 `add: dsh-plugin-vocal-remover`。合并后目录站与市场通常一天内自动刷新。

> 目录条目的确切字段以该仓库 README 为准（我这台机器访问 GitHub raw 被网络策略拦住，没能逐字核对）。如果它只接受表格行，就把上面四项填成一行的四列。

## 4. PR / 市场描述草稿

**中文**：在 DSH 对话里直接说"把这首歌去掉人声"，插件会把它交给 MVSEP 云端分离并下载结果；支持人声/伴奏、主唱/和声、四轨拆分。需要自己的 MVSEP 免费 token（50 次/天），音频会上传到 mvsep.com。

**English**: Remove vocals or split stems from a song inside the DSH chat through the MVSEP cloud API — vocals/instrumental, karaoke, or four stems, with results saved locally. Requires your own free MVSEP token (50 separations/day); the audio is uploaded to mvsep.com.

## 5. 上架后

- 改代码 → 改 `CHANGELOG.md` → `npm version patch|minor` → `git push --tags` → `npm publish`；目录的 star 数/版本/说明由 CI 每日刷新，不用再提 PR。
- 被问得最多的两点是「能不能不去 MVSEP」和「token 怎么拿」，README 里已经把这两条放在最前面了。
