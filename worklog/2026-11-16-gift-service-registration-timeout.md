# PhilaGift 卡开屏：注册文件名对不上（2026-11-16）

## 现象

重装 2.3.19 安装包后，PhilaGift 一直停在开屏动画，约两分钟后 renderer 抛：

```
Timed out waiting for the background service to start
```

## 结论

**后台服务一直是健康的，desktop 在等一个永远不会被写入的注册文件。**

`packages/cli/src/services/service-config.ts` 的 `filename()`：

```ts
if (channel === "latest" || channel === "beta" || channel === "next") return "service.json"
return `service-${channel}.json`
```

gift 渠道写 `service-gift.json`。

而 `packages/desktop/src/main/service/cli-version.ts` 的 `serviceFile()` 只认两种情况：

- `OPENCODE_DESKTOP_SERVER_CHANNEL=local` → `service-local.json`
- 版本以 `0.0.0-dev-` 开头 → `service-dev.json`
- 其他一律 `undefined`（即共享的 `service.json`）

`0.0.0-gift-202611151726` 不以 `0.0.0-dev-` 开头，于是被当成 released 构建，`serviceFile` 返回 `undefined`，`preferred` 落到 `service.json`。**desktop 与 CLI 对同一个渠道的文件名认知不一致。**

## 失败链条

`AppData/Roaming/ai.phila.gift/logs/20261115T174719/main.log` 的实际记录：

```
[01:47:20.098] v2 CLI executable staged        version: 0.0.0-gift-202611151726
[01:47:20.239] v2 CLI background service starting
               { reason: 'version-mismatch', previousVersion: '0.0.0-dev-1019' }
```

1. 目录 `.../ai.phila.gift/opencode/` 里残留旧渠道的 `service.json`（version `0.0.0-dev-1019`，进程仍占着固定端口 3084）。
2. `registrationCandidates` + `pickRegistration` 扫描目录，选中了应答的 `service.json`。
3. `ensure()` 发现版本不符 → `replace` → `stop()` 把 `service.json` **删掉**，留下 `service.json.pty-handoff`。
4. 新 CLI 启动后按 gift 渠道写 `service-gift.json`。
5. `ensure()` 的 `file` 在进入循环前就固定成了 `service.json`，只认这个名字 → 一直读不到 → 2 分钟超时。

旁证：`netstat` 显示 3084 由 pid 18632 监听，`service-gift.json` 里正是这个 pid 和 `0.0.0-gift-202611151726`，`/api/info` 返回 401（需认证），说明服务本身完全正常。

## 修复

### 1. `serviceFile` 按版本推导渠道名

新增 `versionChannel()`，从 `0.0.0-<channel>-<build>` 里取 channel；除 latest/beta/next 外一律返回 `service-<channel>.json`，与 CLI 的 `filename()` 对齐。dev 行为不变（仍在 `0.0.0-dev-*` 分支），released 仍返回 `undefined`。

### 2. `pickRegistration` 带回注册版本，旧渠道服务先退场

`answering()` 现在返回注册文件里的 version（`false` 表示不应答），`pickRegistration` 返回 `{ file, version }`。`connect()` 里：

- 选中的文件不是本渠道的 `preferred`，且版本与本次构建不同 → 先用 `Service.stop({ pty: "clear" })` 让它退场，本次启动直接按 `preferred` 走；
- 版本相同则照旧采用它，保留 `8f0afe23` 修的「CLI 报 dev 版本却写 `service.json`」的可采用路径。

这样即使目录里又出现别的渠道留下的注册，也不会再把 `ensure()` 钉死在一个会被删掉的名字上。

## 验证

- `packages/desktop`：`bun test src/main/service/cli-version.test.ts` → 26 pass / 0 fail（新增 gift、preview-a 两条 `serviceFile` 用例）
- `packages/desktop`：`bun run typecheck:tsc` 通过
- 用真实 userData 跑一次解析：`preferred` 由 `undefined` 变为
  `C:\Users\HP\AppData\Roaming\ai.phila.gift\opencode\service-gift.json`，candidates 仅此一项
- 3084 上的存活服务 `/api/info` 返回 401（认证缺失），确认服务健康

## 待做

重新打包后重装验证。打包命令沿用上一轮：

- CLI：`OPENCODE_CHANNEL=gift OPENCODE_TARGET=windows-x64-baseline bun run script/build.ts --skip-install`
- Desktop：`OPENCODE_CHANNEL=gift bun run build`

另外，`sidecar-probe.ts` 也在用 `serviceFile`，但 gift 走 isolated 分支不经过它，prod/dev 的取值与修复前一致，行为不变。
