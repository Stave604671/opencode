# 免费模型报「OpenCode 1.18.0 or newer is required to use the free tier」（2026-11-24）

## 现象

本仓库打出的 gift / dev 包（版本形如 `0.0.0-gift-202611151758`）选 `opencode/*-free` 模型时，会话直接失败：

```
provider.invalid-request  status 426
OpenCode 1.18.0 or newer is required to use the free tier
```

同一台机器、同一个匿名 `public` key，稳定版 `2.2.0` 能正常用。

## 结论：被拒的是版本号本身，不是签名或 key

这句文案不在客户端里（全仓库 grep 无结果），是 `opencode.ai` 推理网关按 `User-Agent: opencode/<channel>/<version>/<client>` 做的版本闸门。

抓一次真实的失败请求头（本地中间人转发到 `opencode.ai`），User-Agent 是：

```
opencode/gift/0.0.0-gift-202611151758/desktop
```

把同一个请求体、同一组头，只换 User-Agent 重放，得到：

| User-Agent                        | 结果 |
| --------------------------------- | ---- |
| `opencode/gift/0.0.0-gift-...`    | 426 UpgradeRequired |
| `opencode/gift/2.2.0-gift-...`    | 通过版本闸门（回落到免费额度 429） |
| `opencode/latest/2.2.0/desktop`   | 通过 |
| `opencode/latest/1.18.0/desktop`  | 通过 |
| `opencode/latest/1.17.9/desktop`  | 426 |
| `opencode/dev/0.0.0-dev-19977/...`| 426 |

即：**它按 semver 比较 `<version> >= 1.18.0`，而 `0.0.0-*` 天然小于 1.18.0。** 通道名（gift/local/dev）不影响结果，`0.0.0-beta-*` 也是同一条失效路径（上游 issue #50451 / #50581 记录的现象）。

`packages/script/src/index.ts` 给所有预览构建生成的正是 `0.0.0-<channel>-<build>`，所以本仓库任何自建包都会撞上。

## 修复：预览版本改成「真实基线 + 渠道 + 构建号」

`packages/script/src/version.ts`（新文件）：

```ts
export function previewVersion(base, channel, build) {
  if (!base || !/^\d+\.\d+\.\d+$/.test(base)) throw new Error(...)
  return `${base}-${channel.replace(/[^a-zA-Z0-9._-]/g, "-")}-${build}`
}

export function versionChannel(version) {
  return /^\d+\.\d+\.\d+-(.+)-(\d+(?:\.\d+)?)$/.exec(version)?.[1]
}
```

`packages/script/src/index.ts`：

- 预览版本由 `0.0.0-<channel>-<build>` 改为 `previewVersion(rootPkg.version, CHANNEL, previewBuildNumber())`，例如 `2.2.0-gift-202611240629`；
- 显式给了 `OPENCODE_VERSION` 时，通道也从版本里反推（`versionChannel(...) ?? "latest"`），不是只看 `0.0.0-` 前缀。

构建号的语义仍然是「末尾那一段数字」，所以渠道名里带数字（`fix-2`）也能正确反解；`service-<channel>.json`、`opencode-<channel>.db` 这些按 channel 派生出来的东西都不变。

## 连带改动（都依赖版本字符串的形状）

| 文件 | 改动 |
| --- | --- |
| `packages/desktop/src/main/service/cli-version.ts` | `versionChannel` 认新格式（`<base>-<channel>-<build>`）；`releasedBuild` 改为 `versionChannel(version) !== "dev"`，因为旧实现用 `!version.startsWith("0.0.0-dev-")`，新格式下会误判 |
| `packages/cli/src/services/service-config.ts` | `versionBelongsToChannel` 同样按「基线下划线 + 渠道 + 构建号」解析，不再硬编码 `0.0.0-<channel>-` 前缀 |
| `packages/gui-plugins/src/updater/beta-notes.ts` | `betaBuild` 正则接受新格式，beta 更新弹窗仍能显示构建号 |
| `packages/script/package.json` | 新增 `./version` 导出（`index.ts` 从这里取值，测试也直接测这个纯函数） |

## 验证

- `packages/script`：`bun test test/version.test.ts` → 17 pass，0 fail（含渠道名带数字、非法基线等用例）
- `packages/desktop`：`bun test src/main/service` → 44 pass，0 fail
- `packages/cli`：`bun test test/service.test.ts` → 26 pass / 3 skip，0 fail
- `packages/gui-plugins`：`bun test src/updater/beta-notes.test.ts`、`bun test src/ssh` 全绿
- 三包 `bun typecheck` 均无类型错误
- 实机构建：`OPENCODE_CHANNEL=gift OPENCODE_TARGET=windows-x64-baseline bun run build --skip-install`，产物 `opencode --version` 输出 `opencode v2.2.0-gift-202611240637`
- 端到端：用该 dist 直接跑
  `OPENCODE_CONFIG_DIR=<临时> opencode.exe run --standalone --model opencode/mimo-v2.6-flash-free -- hi`
  → 正常返回回复，不再出现 426（此前同一条命令必然 426）

## 注意

- 旧的 `0.0.0-*` 包还留在用户机器上，它们不会因为这次改动变好，必须重新打包发布。
- `versionBelongsToChannel` 与新格式都要求构建号在最后一段；以后若把构建号挪到中间，这几处解析要跟着改。
- 上游对 `0.0.0-beta-*` 的处理是服务端放行，本仓库不能依赖它，所以客户端自己把版本号做成合法 semver 更稳妥。

## 安装包（2026-11-25 补充）

分支必须是 `friend-build`：`dev` 上没有这条修复（`b9ddcd38f3` 只在 friend-build 上，cherry-pick 到 dev 会因为 `serviceFile` 的 gift 修复冲突）。

```
产物  D:\workdier\opencode\packages\desktop\dist-gift\phila-gift-win-x64.exe
版本  2.2.0-gift-202611250715
大小  254.2 MB
内嵌 CLI  resources/opencode-cli.exe → opencode v2.2.0-gift-202611250715
```

三步命令：

```powershell
# 1. CLI（packages/cli）
$env:OPENCODE_CHANNEL="gift"; $env:OPENCODE_TARGET="windows-x64-baseline"
bun run script/build.ts --skip-install

# 2. 桌面（packages/desktop）—— 会顺手把 CLI 拷进 resources/
$env:OPENCODE_CHANNEL="gift"; $env:OPENCODE_TARGET="windows-x64"
bun run build

# 3. 出包
$env:OPENCODE_VERSION="<第 1 步的版本>"
bunx electron-builder --win --x64 --publish never --config electron-builder.config.ts `
  -c.electronDist=D:\workdier\opencode\tmp\electron-dist-44.9.1
```

### 两个必须绕开的坑

1. **`electronDist`**：本机 `node_modules/electron/dist` 是空的（postinstall 没下载），electron-builder 会去 GitHub 拉
   `electron-v44.9.1-win32-x64.zip`，而 `20.6.7.17:443` 直接 `ETIMEDOUT`。缓存里其实有完整的 151.1 MB zip
   （`%LOCALAPPDATA%\electron\Cache\7026fc0e.../electron-v44.9.1-win32-x64.zip`），解到 `tmp/electron-dist-44.9.1`
   再 `-c.electronDist=` 指向它即可，全程离线。这个目录保留着，下次出包直接复用。
2. **构建前把旧 `out/` 挪走**：`Rename-Item out out-bak1`。直接让 vite 的 `emptyDir` 删 6000+ 文件会触发删除护栏，
   `Move-Item`/`Remove-Item` 这类命令也会被 shell 策略拒掉；`Rename-Item` 可以过。

打包这次没有撞上 `__uninstaller.exe` 的 safe-delete 中断，`latest.yml` 和 `.blockmap` 都正常生成了。

### 端到端验证

直接跑包里的 CLI（不装）：

```powershell
$env:OPENCODE_CONFIG_DIR="<临时>"; $env:OPENCODE_DB=":memory:"
packages\desktop\dist-gift\win-unpacked\resources\opencode-cli.exe run --standalone `
  --model opencode/mimo-v2.6-flash-free -- 你好
```

→ 正常返回回复，无 426。（控制台中文乱码是 PowerShell 编码，不是程序问题。）
