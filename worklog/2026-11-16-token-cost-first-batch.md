# Token 成本首批优化与终端输出策略（2026-11-16）

## 背景

按“保守、保 cache、保输出质量”的选择，先做不破坏 prompt cache 的成本优化，64K 小模型策略暂缓。

本轮只改四类内容：

1. 工具结果出生上限
2. websearch 只给摘要
3. read 默认页大小
4. 主请求只回放最近一条 reasoning

另外确认并收紧了终端（shell）输出的模型可见策略。

## 改动

| 项 | 之前 | 现在 | 位置 |
|---|---:|---:|---|
| 通用工具输出 | 2,000 行 / 50 KiB | 1,500 行 / 32 KiB | `packages/core/src/tool-output.ts` |
| read 默认页 | 2,000 行 / 50 KiB | 1,000 行 / 24 KiB | `packages/core/src/tool/read-filesystem.ts` |
| read 描述 | capped at 2000 | capped at 1000 | `packages/core/src/tool/plugin/read.ts` |
| shell 模型可见尾部 | 50 KiB | 16 KiB / 800 行 | `packages/core/src/shell.ts` |
| websearch 模型内容 | 全部结果全文 | top 5，每个 600 字摘要 | `packages/core/src/tool/plugin/websearch.ts` |
| 历史 reasoning | 同模型全部回放 | 主请求只回放最新一条 | `packages/core/src/session/runner/to-llm-message.ts`、`model-request.ts`、`runner/llm.ts` |

### websearch 的细节

- 结构化 `output` 仍保留全部结果和全文，UI/后续工具可用。
- 模型只看到前 5 条的标题、URL、发布时间和最多 600 字摘要。
- 被截断的正文会提示“Use webfetch with this URL for the full page.”
- 超过 5 条时追加“[N more results omitted...]”。

### reasoning 的细节

- `toLLMMessages` 新增 `{ reasoning: "all" | "latest" }`，默认 `all`，保持现有测试和压缩行为不变。
- 只有主请求（`SessionRunnerLLM.runStep`）传 `latest`；压缩仍看完整 transcript。
- 这样当前工具循环仍保留最近一步的思考连续性，但不会把几百步前的 reasoning 反复发送。

## 终端输出策略（确认结果）

**模型不会动态读取全部终端输出。**

- 前台 `shell`：工具调用等待命令结束，只返回**最后**一段输出（现在 16 KiB / 800 行），并附完整输出文件路径。命令运行期间 UI 可以实时看输出，但模型看不到。
- 后台 `shell`：立即返回 shell ID 和输出文件路径；命令结束时再发一条 synthetic 通知，内容同样是有界尾部。系统提示明确要求不要轮询。
- 用户自己在终端执行的 shell：结束时按 `SessionMessage.Shell` 注入，输出同样走 `Shell.result` 的有界捕获，不是无限全文。
- UI 的实时终端流走 `Shell.output`（1 MiB 上限），只用于显示，不进入模型上下文。

所以“终端一直输出”本身不会直接增加模型 token；真正的成本来自**命令结束后的尾部结果被后续每一步重复发送**。本轮把这条尾部从 50 KiB 降到 16 KiB，并且不改变“等结束再取尾部”的策略。

## 验证

- `packages/core`：
  - `bun test test/tool-output.test.ts test/tool-websearch.test.ts test/tool-shell.test.ts test/session-runner.test.ts test/session-compaction.test.ts test/session-runner-message.test.ts --timeout 30000`
  - 427 pass / 63 skip / 0 fail
  - `bun typecheck` 通过
- 全量 core 测试有 268 个环境相关失败（WSL 里没有 `/bin/bash`，shell-scan parity 用例），与本次改动无关。

## 打包

- CLI：`OPENCODE_CHANNEL=gift OPENCODE_TARGET=windows-x64-baseline bun run script/build.ts --skip-install`
  - 版本：`0.0.0-gift-202611151726`
- Desktop：`OPENCODE_CHANNEL=gift bun run build`
- 安装包：`packages/desktop/dist-gift/phila-gift-win-x64.exe`（约 266 MB）
- 已确认安装包内 `resources/opencode-cli.version` 为 `0.0.0-gift-202611151726`，并且内置 CLI 可执行 `--version`。

## 后续（未做）

- 按 cache 阈值做一次性历史老化，而不是每步裁剪。
- `AGENTS.md` 超长时生成 digest。
- gift home 的 companion 小 agent。
- 64K 小模型策略与 Loop Guard。
