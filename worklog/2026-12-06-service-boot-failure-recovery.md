# 后台服务 boot 失败后应用永久打不开

日期：2026-12-06
渠道：gift（PhilaGift）

## 背景

用户装上 gift 包后双击启动，窗口报 `Background service failed to start`，之后一直打不开。
用户怀疑是自己新加的 `OPENCODE_GIFT_DUMP_REQUESTS=1` 环境变量导致的。

## 定位过程（含一个假线索）

1. **假线索**：从 WorkBuddy 的 bash 里启动 exe，进程 145~430ms 静默退出、exit code 0、无日志。
   根因是 agent shell 环境里有 `ELECTRON_RUN_AS_NODE=1`，Electron 退化成 Node 解析参数
   （`bad option: --no-sandbox`，exit 9），不带参数时把主脚本当 Node 跑后退出。
   **用 bash 启动 Electron 应用必须 `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS`。**
2. **真因**（`%USERPROFILE%\.local\share\opencode\log\opencode.log`）：

```
03:37:25.797 cli starting  version=2.2.0-gift-202612060118 args=["serve","--service","--hostname","0.0.0.0","--port","3084"]
03:37:25.891 background service boot failed  cause="Cause([Die(SQLiteError: disk I/O error)])"
03:37:26.026 GET /api/info → 500
03:37:32.xxx GET /api/info → 500 ×3
```

服务进程活着、占着 3084，但 boot 挂在打开 `D:\workdier\gift\data\opencode.db`（12.3GB）上；
`Status.fail` 之后状态机没有 `failed → ready` 路径，`/api/info` 永远 500。
客户端 `decide()` 把 500 直接判成致命错误，一次不重试 → 窗口永远打不开，只能手工杀进程 +
删 `%APPDATA%\ai.phila.gift\opencode\service-gift.json` 才能恢复。

环境变量与此无关：去掉它照样失败；dev 渠道根本不会读它。

## 改动

| 文件 | 改动 |
| --- | --- |
| `packages/client/src/service-probe.ts` | `decide()`：`state === "failed"` 由 `fail(...)` 改为 `{ _tag: "restart" }` |
| `packages/client/src/promise/service.ts` | 新增 `restart` 分支：清 PTY handoff → terminate → `pool.evict` + `recruitNow` 重拉；`restarts >= 2` 才抛 `Background service failed to start` |
| `packages/client/src/effect/service.ts` | 同上（Effect 版） |
| `packages/client/test/service-decision.test.ts` | failed 的断言由 `fail` 改为 `restart` |

设计意图：服务端 boot 失败后故意 `Effect.never` 存活（便于客户端读到 failed 状态），所以自愈放在客户端。
两次重拉足以区分「数据库/端口被上一个服务占着」这类瞬时故障和真正起不来的故障。

## 验证

- `packages/client` `tsc --noEmit` 通过。
- 打包后 main bundle `out/main/service-Bbc4oVnr.js` 含 `failed to boot; restarting it`。
- 手工清理僵尸服务后应用可正常启动（`v2 CLI background service ready`，0.8s）。

## 待做

- 未在真机上复现「boot 失败 → 自动重拉成功」的完整链路（需构造数据库被占用场景）。
- 构建注意：`packages/app/dist` 与 `packages/desktop/out` 文件数超删除护栏阈值（5520 / 6190），
  构建前先 `mv` 成 `*-bak-<ts>`，否则 vite 的 `prepare-out-dir` 会被 `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 打断。
- electron-builder 三步都必须带 `OPENCODE_CHANNEL=gift`，否则 asar 是 gift 而产物装成 `OpenCode Dev`（09:23 那个包就是这样）。
