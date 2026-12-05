# Qwen4 本地模型的思考档位适配（2026-12-06）

## 需求

主人本地部署了 Qwen4-35B-A3B-FP8（vLLM，`http://10.30.0.43:8481`），在礼物版里添加为自定义模型后，希望：

1. 能关闭深度思考，或选择思考强度；
2. 采样参数按 Qwen4 官方文档的推荐值配置，并且页面上留口可以自己改；
3. 推理强度直接出现在模型选择器旁的变体下拉框里（截图里已有 Default/Low/Medium/High，但对 Qwen4 无效）。

## 根因

- Qwen4 的思考控制走 **chat template**：`chat_template_kwargs.reasoning_effort`（取值 `xhigh/high/low/off`），`enable_thinking:false` 等价于 `reasoning_effort:"off"`。
- OpenCode 默认给没有 reasoning 能力声明的模型生成通用变体（low/medium/high），发的是**顶层** `reasoning_effort` 字段。Qwen4 的模板不认顶层字段，所以截图里那四个档位切了等于没切。
- 发送通道验证：变体 `body` 经 `withVariant → model.body → settings.body → http.body`，在协议体构建之后由 `route/transport/http.ts` 的 `bodyWithOverlay` 深合并进最终 JSON，**不会**被 `OpenAIChatBody` 严格 schema 剥离。`chat_template_kwargs`、`top_k`、`min_p`、`repetition_penalty` 都能到线上。用户既有 `digital` 配置能用 `chat_template_kwargs` 就是这条路径。

## 方案（方案 A：配置驱动，core 零改动）

模型名含 `qwen4`（不区分大小写）时，`mergeLocalModel` 给该模型写入显式 `variants`，覆盖通用解析：

| 变体 | chat_template_kwargs | 采样（Qwen4 官方推荐） |
| --- | --- | --- |
| `off` | `reasoning_effort:"off"` + `enable_thinking:false` | temp 0.7 / top_p 0.80 / top_k 20 / min_p 0 / presence 1.5 / repetition 1.0 |
| `low` | `reasoning_effort:"low"` | temp 1.0 / top_p 0.95 / top_k 20 / min_p 0 / presence 0 / repetition 1.0 |
| `high` | `reasoning_effort:"high"` | 同 low |
| `xhigh` | `reasoning_effort:"xhigh"` | 同 low |

- 不写 `capabilities.reasoning`，避免 core 再自动生成一套顶层档位打架。
- 页面留口：添加模型对话框对 qwen4 显示 Temperature / Top P / Presence penalty 三个输入框；只覆盖用户实际填写的键，未填的保持官方默认。读回时按 `off` 变体与默认值的差集还原。
- 变体 `body` 里的采样字段是原始 JSON 字段，直接进 HTTP body（不走 `generation` 通道，那条路到不了请求体）。

## 改动

- `packages/desktop/src/main/qwen4-variants.ts`（新）：`isQwen4` / `qwen4Variants` / `readSampling`，纯函数。
- `packages/desktop/src/main/qwen4-variants.test.ts`（新）：12 条测试，覆盖识别、四档内容、覆盖优先、读回。
- `packages/desktop/src/main/gift.ts`：`mergeLocalModel` 写入变体并清掉 `capabilities.reasoning`；`readLocalModels` 带出 `sampling`。
- `packages/desktop/src/preload/types.ts`、`packages/app/src/runtime/platform/platform.tsx`：`sampling` 字段贯穿 IPC 类型。
- `packages/app/src/providers/models/add-dialog.tsx`：qwen4 时显示采样输入区。
- `packages/app/src/runtime/i18n/en.ts`、`zh.ts`：新增 5 个键。

## 验证

- `bun test src/main/qwen4-variants.test.ts` → 12 pass。
- app / desktop `bun run typecheck` → 无错误。
- 既有 `qwen4-35b-fp8` 配置已直接补上 variants（备份 `opencode.json.bak-qwen4`）。
- 真机请求由主人自测（`off` 档位应无思考内容）。

## 提交

- `2802c6445d` feat(gift): give Qwen4 local models chat-template thinking variants（friend-build）

## 打包

- 复用缓存：CLI dist（`2.2.0-gift-202611270720`，源码零改动）、`tmp/electron-dist-44.9.1`。
- 产物：`packages/desktop/dist-gift/phila-gift-win-x64.exe`。