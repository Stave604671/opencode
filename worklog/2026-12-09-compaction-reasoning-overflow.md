# 压缩频繁失败：压缩请求重复回放全部历史 reasoning

日期：2026-12-09
渠道：gift（PhilaGift）

## 现象

12-09 21:05–22:46，`D:/workdier/JCMergeNotes` 会话（模型 `vllm/sw-deepseek-v4.1-flash`）自动压缩连续失败 4 次：

```
status: failed, reason: auto, error: {
  type: "provider.unknown",
  message: "模型未完成回答",
  status: 200,
  response.body: {"error":{"code":"LLM_UPSTREAM_REJECTED",...}}
}
```

同会话还有 1 次 `compaction.interrupted`（用户中途发消息打断）。

## 定位过程

1. **查库**：`D:\workdier\gift\data\opencode.db` → `session_message` 里 `type='compaction'` 共 59 条，失败 6 条，其中 5 条集中在 12-09。
2. **拿真实请求体重放**：`request-dump` 里 21:05 之后有 13 次完全一致的压缩请求（535 条消息，630k 字符），直接 POST 回 `http://127.0.0.1:17631/v1/chat/completions`：
   - 原样请求 → 稳定 `LLM_UPSTREAM_REJECTED`（连打 3 次都拒）
   - 二分到消息条数：**513 条通过（2.44MB），514 条被拒（2.45MB）**
   - 去掉 tools → 通过；把正文截断到 200 字符/条 → 通过
   说明是请求体积撞上网关上限，不是模型拒答。
3. **对比体积**：同一时刻的正常对话请求只有 **1.25MB / 531 条**，而压缩请求是 **2.49MB / 535 条**。同一条对话，压缩后体积翻倍。

拆开逐项统计，差异只有一个来源：

| | 正常请求 | 压缩请求 |
| --- | --- | --- |
| 带 `reasoning_content` 的消息 | 1 条（最新） | **120 条** |
| reasoning 字符数 | 6,769 | **297,277** |
| `reasoning_details` 字节 | 8,667 | 439,573 |
| 消息正文 + tools | 1.25MB | 1.25MB |

正文和工具结果完全一致，多出来的一倍全是历史思维链。

4. **读源码**：`packages/core/src/session/compaction.ts` 的 `transcript()` 调用 `SessionModelRequest.baseTranscript()` 时没有传 `reasoning`，而 `baseTranscript` 的默认值是 `"all"`：

```ts
// model-request.ts
/** Primary requests replay only the newest reasoning; compaction keeps the full transcript. */
readonly reasoning?: ReasoningReplay
...
reasoning: input.reasoning ?? "all"
```

主对话路径 `packages/core/src/session/runner/llm.ts:232` 显式传了 `reasoning: "latest"`，压缩路径没有。于是压缩把整个会话的思维链全量重发一次。

## 为什么是「最近才频繁」

`reasoning: "latest"` 是 2026-11-16 的 `32c3273fca fix(core): bound tool output and replay only latest reasoning` 引入的，当时只改了主对话路径。模型上下文越长、带 reasoning 的轮次越多，压缩请求的相对膨胀就越严重；一旦越过网关约 2.44MB 的上限，每次压缩都必然失败，且因为网关用 HTTP 200 + 错误 JSON 返回，OpenCode 归类成 `provider.unknown`（可重试），只能反复重试同一个超限请求。

## 改动

| 文件 | 改动 |
| --- | --- |
| `packages/core/src/session/compaction.ts` | `transcript()` 传 `reasoning: "latest"`，与主对话请求一致；附注释说明原因 |
| `packages/core/test/session-compaction.test.ts` | 新增 `summary requests replay only the newest reasoning`：三条带 reasoning 的回复，断言只有最新一条进入压缩请求 |

修复后同一条失败请求体积：2.49MB → **1.24MB**。

已验证：把 `reasoning: "latest"` 临时去掉，新测试立刻失败（`Received` 里能看到 A/B 两条旧 reasoning），加回后通过。

测试：`packages/core` 下 `bun test test/session-compaction.test.ts test/session-runner-message.test.ts test/session-native-compaction.test.ts` → 71 pass。

## 未决问题

- 网关这个错误很坑：HTTP 200 + `LLM_UPSTREAM_REJECTED` + `模型未完成回答`，既不是 4xx 也没有 overflow 字眼，`classifyProviderFailure` 只能判成 `UnknownProvider`（可重试），压缩的收缩分支（`SHRINK_STEPS`）永远进不去。本次靠「不发那么大」绕过了，但同类超限仍会退化成无意义重试。
- 是否要让压缩请求也受 `fitOutput` 的体积预算约束（不只是 token 估算），值得单独评估。
