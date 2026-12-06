# Qwen4 思考控制调试开关 (2026-12-06)

## 背景

用户报告：切到 Off 档位后，回复正文里仍混有英文自述（"I need to investigate this further"、"Keep it short and casual, matching the persona"）。截图显示消息底部标着 `qwen4-35b-fp8 Off · 4 秒`，但内容里出现模型规划性自言自语。

## 已确认事实

用脚本直连 `10.30.0.43:8481` 测试三轮，**都是干净的**：

| 场景 | reasoning_content | content |
| --- | --- | --- |
| 纯文本 + off | 空 | 正常回复 |
| 带工具 + off（流式） | 无该字段 | 正常回复 |

说明 `reasoning_effort:"off"` 参数本身没问题，模型确实不吐思考内容。

## 问题定位方向

礼物版实际发出的请求和脚本测试不一样：它带了完整 system prompt（人格设定 + 工具目录 + 项目指令），上下文更复杂。模型在这种上下文下可能把规划写进了正文。这属于模型行为，不是参数没生效。

要确定到底是"参数没送到"还是"模型自己写的"，需要看**真实发出去的请求体**。vLLM 服务端日志用户看不到，所以加调试开关。

## 实现方案

### 1. HTTP 传输层落盘 (`packages/ai/src/route/transport/http.ts`)

在 `jsonRequestParts` 里加 `dumpRequest` 函数：当环境变量 `OPENCODE_DUMP_REQUESTS` 指向目录时，把每个出站 JSON body 追加写入该目录下的 `.jsonl` 文件，每行一个请求（时间戳 + URL + 完整 body）。

条件严格限定：不设环境变量就完全不影响，不碰文件。

### 2. CLI 入口自动设置 (`packages/cli/src/index.ts`)

gift 渠道且 `OPENCODE_GIFT_DUMP_REQUESTS=1` 时，自动创建 `Global.Path.data/request-dump` 目录并设置 `OPENCODE_DUMP_REQUESTS`。

### 3. 桌面端主进程传递 (`packages/desktop/src/main/gift.ts`)

`configureGift()` 里检查 `OPENCODE_GIFT_DUMP_REQUESTS=1`，创建 `userData/request-dump` 目录并设置环境变量。后台服务继承主进程环境变量，所以 CLI 启动时能读到。

## 使用方法

用户安装新包后，设置系统环境变量 `OPENCODE_GIFT_DUMP_REQUESTS=1`，重启礼物版，复现问题。然后在 `C:\Users\HP\AppData\Roaming\ai.phila.gift\request-dump\` 下查看 `.jsonl` 文件，找到对应请求的 `chat_template_kwargs` 字段，确认 `reasoning_effort` 是否为 `"off"`。

## 提交

- commit: `0a0c7fab48` on `friend-build`
- 安装包：`D:\workdier\opencode\packages\desktop\dist\phila-gift-win-x64.exe`（254 MB）

## 后续

等用户反馈 dump 结果，再决定是修代码还是就这样（模型行为）。