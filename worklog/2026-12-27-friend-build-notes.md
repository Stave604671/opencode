# friend-build 分支维护笔记（本机踩坑汇总）

日期：2026-12-27
分支：`friend-build`

这份笔记汇总本机调试、打包过程中反复用到的经验和坑，供换机器或接手的人参考。

## 1. 渠道与打包（gift / PhilaGift）

- 本仓库带自定义 `gift` 渠道：应用名 **PhilaGift**，appId `ai.phila.gift`，独立 userData `%APPDATA%\ai.phila.gift`。
- gift 渠道打包三步（分别在 `packages/cli` 和 `packages/desktop` 目录下执行）：

  | 步骤 | 命令 | 耗时 |
  | --- | --- | --- |
  | CLI | `OPENCODE_CHANNEL=gift OPENCODE_TARGET=windows-x64-baseline bun run script/build.ts --skip-install` | ~7.5 min |
  | Desktop 编译 | `OPENCODE_CHANNEL=gift OPENCODE_TARGET=windows-x64 bun run build` | ~6.7 min |
  | 出安装包 | `OPENCODE_CHANNEL=gift OPENCODE_TARGET=windows-x64 bunx electron-builder --win --x64 --publish never --config electron-builder.config.ts` | ~5.5 min |

- 产物：`packages/desktop/dist-gift/phila-gift-win-x64.exe`。
- **三步都必须带 `OPENCODE_CHANNEL=gift`**，漏了会装成 `OpenCode Dev` / 写到 dev 的 userData。
- **target 名称两边不同**：CLI 用 `windows-x64-baseline`，desktop 用 `windows-x64`（desktop 的 `script/utils.ts` 会映射到同一个 baseline 包）。desktop 用错 target 会去下载已发布的 CLI，而不是用本地构建。
- gift 桌面端是 isolated 的：`XDG_STATE_HOME` 指向自己的 userData，后台服务固定端口 `0xC0C`（3084），注册文件 `opencode/service-gift.json`。

### 构建相关坑

- **删除护栏**：electron-vite 的 `emptyDir` 清理 `packages/app/dist/_assets`（5000+ 文件）以及 `packages/desktop/out`（6000+ 文件）会触发 bulk-delete 确认护栏，构建中断。构建前先把旧目录整体 `mv` 成 `dist-bak-<ts>` / `out-bak-<ts>`，不要直接删。
- electron-builder 收尾删临时 `*.__uninstaller.exe` 也会被护栏打断（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`）。**此时 exe 已经签名写完，属于打包成功**，只是缺 `latest.yml` / `.blockmap`（本地安装不需要）；手工清掉临时 7z 和 uninstaller 即可，不要重跑。
- 校验包内是否含最新修复：在 `dist-gift/win-unpacked/resources/app.asar` 里搜关键字，例如新版注册文件名逻辑含 `versionChannel` 正则 `/^0\.0\.0-([a-zA-Z0-9._-]+?)-\d+$/`；旧版只有硬编码的 `service-dev.json` / `service-local.json`。
- 改了公开的 Protocol / Server `HttpApi` 后，必须在 `packages/client` 跑 `bun run generate`；否则 app 会出现字段缺失（例如改 `Config.Patch` 后报 `shell` 缺失）。
- `packages/app/src/custom-elements.d.ts` 在 git 里是符号链接，Windows 检出后变成一行路径文本，会导致 typecheck 失败（TS1128）。该分支已改为内联声明，换机器若又被 checkout 成链接，注意还原成普通文件。

## 2. 服务注册文件命名（2026-11-16 踩过）

- CLI 侧 `packages/cli/src/services/service-config.ts` 的 `filename()`：latest / beta / next → `service.json`，其余渠道 → `service-<channel>.json`。
- Desktop 侧 `serviceFile()` 必须与之一致，版本字符串 `0.0.0-<channel>-<build>` 是唯一推导依据；不一致会出现「服务健康但 desktop 永远等不到注册文件」。
- 更隐蔽的一层：`client` 的 `ensure()` 在轮询前就固定了注册文件路径。若指向别的渠道文件，`ensure` 会 replace 并删除它，然后继续盯这个名字，而新服务写在自己的名字下 → 表现为「卡开屏约 2 分钟后 `Timed out waiting for the background service to start`」。
- 诊断顺序：
  1. `netstat -ano | grep 3084` —— 端口被监听说明服务活着，问题在文件发现；
  2. 比对 `%APPDATA%\ai.phila.gift\opencode\service-*.json` 里的 version/pid 与 `logs/<ts>/main.log` 的 bundled version，以及 `/api/info` 的 pid。
- 详细记录：`worklog/2026-11-16-gift-service-registration-timeout.md`。

## 3. 后台服务 boot 失败自愈（2026-12-06）

- 现象：窗口报 `Background service failed to start`，之后永久打不开。
- 根因：服务 boot 时打开 SQLite 报 `SQLiteError: disk I/O error`（多半是上一个被替换的服务进程还占着库），状态机进入 `failed` 后不可恢复、`/api/info` 永远 500；客户端 `decide()` 把 500 当致命错误一次都不重试。
- 修复：`packages/client/src/service-probe.ts` 对 `state === "failed"` 返回 `restart`；promise / effect 两个 `ensure()` 增加自愈分支（清理 pty handoff、terminate 旧进程、`pool.recruitNow()`），最多重启 2 次。
- `OPENCODE_GIFT_DUMP_REQUESTS=1` 这个环境变量与此故障无关（已实测排除）。
- 详细记录：`worklog/2026-12-06-service-boot-failure-recovery.md`。

## 4. 压缩请求 reasoning 溢出（2026-12-09）

- 现象：长会话自动压缩连续失败，provider 返回 200 但 body 是 `LLM_UPSTREAM_REJECTED`。
- 根因：压缩请求把历史每条回复的 reasoning 全部回放，长会话请求体积翻倍并超出模型窗口。
- 修复：`packages/core/src/session/compaction.ts` 的 `transcript()` 传 `reasoning: "latest"`，只回放最新一条 reasoning，与主请求一致。
- 注意：该文件曾被以错误编码保存（带 BOM、注释变成 `鈥?`/`鈫?` 乱码），提交前已恢复原文。
- 详细记录：`worklog/2026-12-09-compaction-reasoning-overflow.md`。

## 5. 本机调试陷阱

- **`ELECTRON_RUN_AS_NODE=1`**：Agent shell 环境里可能有这个变量。它会让 Electron 退化成普通 Node，直接启动桌面应用会 100~400ms 静默退出（exit 0），带 `--no-sandbox` 之类参数则报 `bad option`（exit 9）。从命令行测试应用时务必：
  `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS -u PLAYWRIGHT_MCP_NO_SANDBOX ./PhilaGift.exe`
- 桌面端后台服务是 `detached: true` 的独立进程，关闭窗口/退出应用不会杀掉它（后台任务因此可以继续跑）。
- 排查服务问题前先确认：是不是旧服务进程仍占着端口/数据库；以及 userData 是否有过期的 `service-gift.json` 与 `.pty-handoff`（清掉可避免启动竞争）。
- `packages/app` 和 `packages/desktop` 的旧构建产物可能被挪成 `*-bak-*` 留在本地，不属于源码，不要提交。
- 本机若在 WorkBuddy 的 bash 下跑脚本缺 coreutils，需要在 PATH 前加：
  `export PATH="/c/Users/HP/.workbuddy/binaries/PortableGit/versions/1.3.0/usr/bin:$PATH"`（版本号随本机安装而定）
- bun 1.4.4（`~/AppData/Roaming/npm/bun`）。

## 6. 验证与测试小抄

- 不启动真实桌面的情况下实测 CLI/服务：用 `cli` 构建出的 `opencode.exe` 配合独立 `OPENCODE_CONFIG_DIR` 和独立端口启动 `serve`，从日志读 password，再用 `curl -u opencode:<password>` 调 `/api/info`、`/api/model`、`/api/agent`、`/api/session` 等接口。
- 复现/隔离问题：`OPENCODE_DESKTOP_TEST_ROOT` 可以把桌面端 userData 指到临时目录做对照。
- 桌面应用日志在 `%APPDATA%\ai.phila.gift\logs\<timestamp>\{main,renderer,crash}.log`；服务自身日志在 `~/.local/share/opencode/log/opencode.log`（Windows 对应 `%USERPROFILE%\.local\share\opencode\log`）。
- `packages/desktop/src/main/gift.ts` 的 `OPENCODE_GIFT_DUMP_REQUESTS=1` 会落盘请求体，仅用于排查模型参数是否生效，平时不要开。

## 7. 仓库工作约定

- 每个实质改动写 `worklog/YYYY-MM-DD-<topic>.md`，包含背景、改动、验证、待做。
- 提交信息：`type(scope): summary`（`feat` / `fix` / `docs` / `chore` / `refactor` / `test`）。
- 本仓库不使用 Changesets，不要加 `.changeset` 文件。
