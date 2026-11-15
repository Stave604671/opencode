# 上下文成本与 64K 小模型鲁棒性评估（2026-11-16）

> **执行范围调整（2026-11-16）**：先解决 token 成本问题，64K 小模型策略暂缓。
> 本轮只做与成本直接相关的部分：baseline 瘦身（§3.2④ / §5.7）、工具输出经济（§3.2② / §5.4）、历史老化与 reasoning 回放（§3.2①③ / §5.3）、压缩成本（§3.3B / §5.5）、可观测性（§5.8）。
> §3.3A 的未知 context 默认值、§5.2 的 small/tiny 分档、§5.6 的 Loop Guard、§4 的 64K 循环处理暂不实施。

## 0. 结论先行

仓库的“功能建设”已经到位：会话核心、工具、权限、事件溯源、桌面宠物、记忆与主动搭话都跑通了，80% 的体感是真实的。

现在缺的不是再加一个功能，而是两套横切机制：

1. **上下文经济（Context Budget）**：每一步请求花多少 token、花在哪、超了怎么办。
2. **小模型鲁棒性（Loop Guard）**：模型进入局部最优、重复输出/重复调用/反复误解时，如何打断并保底。

当前架构是“每一步把整段历史重新发一遍，直到压缩”，没有预算、没有逐步裁剪、没有熔断。功能越丰富，历史越长，成本越接近线性甚至二次增长。

我的建议不是重写事件溯源核心，而是在 `SessionHistory` 和 `ModelRequest` 之间加一层 **Budgeted Context Projection**，在 `SessionRunner` 上挂一个 **Loop Guard**。这是增量改造，不是推倒重来。

---

## 1. 评估范围与方法

- 代码：`packages/core` 的会话核心、压缩、工具输出、模型请求；`packages/ai` 的协议降级；`packages/desktop` 的 gift/companion。
- 数据：本机 `~/.local/share/opencode/opencode.db`（227 个会话、26,553 个 assistant step）与 `%APPDATA%/ai.phila.gift/opencode.db`（gift 自身会话）。
- 方法：统计每一步的 token 记录、工具结果的模型可见内容体积、reasoning 体积、压缩记录；用相邻 step 的 token 增量反推真实 chars/token。

> 说明：数据库里的 token 总量包含 prompt cache read。cache read 通常比非缓存 input 便宜一个数量级，所以“token 数惊人”不一定等于“账单惊人”；但对本地模型没有 cache，每一步都是真实 prefill，token 数和延迟都是实打实的。

---

## 2. 仓库建设现状

### 2.1 已经成立的部分

| 层 | 现状 | 评价 |
|---|---|---|
| 会话核心 | v2 事件溯源、`session_inbox`、`SessionExecution`、durable step | 结构清晰，能支撑恢复、压缩、多客户端 |
| 工具/权限 | 统一 Tool registry、permission、插件工具、MCP/CodeMode | 扩展性强，但默认全量暴露 |
| 模型层 | provider 抽象、本地模型发现、OpenAI-compatible、variant | 覆盖广，但本地模型默认值偏乐观 |
| 压缩 | 摘要 + recent tail、native compaction、预压缩 | 设计完整，但触发晚、摘要开销大 |
| Gift 隔离 | `CHANNEL === "gift"`、独立 app id/data dir、独立 config | 隔离做得好，升级不污染原版 |
| Companion | 宠物状态机、记忆、主动搭话、勿扰、项目线索、安全 guard | 产品闭环已经成型 |
| 工程习惯 | worklog、提交规范、测试分层 | 可持续 |

### 2.2 缺口

1. **没有“每请求成本”模型**：只有会话累计 token，没有 system/tools/history/tool-result/reasoning 的分解。
2. **coding agent 的假设渗进了 companion**：同一个 build agent、同一套工具、同一份 `AGENTS.md`、同一个 CodeMode catalog。
3. **工具输出没有经济模型**：50KB/2000 行是固定上限，不随模型窗口缩放，也不随 step 老化。
4. **压缩是唯一的总量控制**，而且是“事后”的：先让上下文涨到阈值，再摘要。
5. **循环控制只有 max steps**，且默认不设；没有重复输出、重复调用、无进展的检测。
6. **本地模型默认值不安全**：未知 context 按 200k 处理，output 默认 32k。

这 6 条正好解释了“功能 80%，但简单任务 token 惊人”。

---

## 3. Token 消耗定位

### 3.1 数据总览

| 指标 | 数值 |
|---|---|
| 会话数 / assistant step 数 | 227 / 26,553 |
| 请求侧 token 总量（input + cache read + write） | 7.20 B |
| 其中非缓存 input | 991.7 M（13.8%） |
| 其中 prompt cache read | 6.21 B（86.2%） |
| 可见输出 / reasoning | 12.1 M / 11.0 M tokens |
| 历史中累计 reasoning 文本 | 46.25 M chars ≈ 15 M tokens |
| 压缩次数 | 25（gift 库 0 次） |

工具结果的“模型可见内容”体积（抽样 2 万条 assistant 消息）：

| 工具 | 调用数 | 模型可见内容总量 | 单次均值 | 单次最大 |
|---|---:|---:|---:|---:|
| `read` | 5,595 | 61.1 MB | 10.9 KB | 3.0 MB（旧版本） |
| `bash` | 8,034 | 13.9 MB | 1.7 KB | 55.6 KB |
| `grep` | 1,858 | 6.0 MB | 3.3 KB | 86.5 KB |
| `websearch` | 24 | 550 KB | 22.9 KB | — |
| `webfetch` | 32 | 167 KB | 5.2 KB | 43.7 KB |

`read` 平均一次 10.9KB；按真实 2.8 chars/token 约 **3.9k tokens**。当前上限 50KB 约 **1.4–1.8 万 tokens**，在 64K 窗口里一次就能吃掉 22%–28%。

### 3.2 六个放大器

**① 每一步全量重放历史（根因）**

`SessionModelRequest.baseTranscript` 把当前历史整体转成请求；`toLLMMessages` 逐条回放。历史里有什么，就发什么：用户文本、assistant 正文、reasoning、每一次工具调用和结果。

于是单步成本 ≈
```
baseline + 全部历史 + 本步新增工具结果 + 输出
```
历史越长，每一步越贵。HFM 会话 494 个 step，累计 **220M 请求 token**（其中 3.22M 非缓存 + 217M cache read）；1667 步的依赖检查会话，累计 716M 请求 token。不是模型贵，是“步数 × 上下文”贵。

**② 工具输出没有 token 预算**

- `packages/core/src/tool-output.ts:13-14`：`MAX_LINES = 2_000`、`MAX_BYTES = 50 * 1024`。
- `packages/core/src/tool/plugin/read.ts:44`：默认最多 2000 行。
- `packages/core/src/tool/html-markdown.ts:50`：webfetch 内部允许 5MB。
- `packages/core/src/tool/plugin/websearch.ts:153-164`：把所有结果的 `content` 直接拼进模型内容；Exa 默认 `numResults: 8`（`exa.ts:55`），单次很容易 20KB+。

真实例子：一个 opencode 会话里问一句兑换码，两次 websearch 返回 20.6KB + 25.1KB，下一步总请求从 13.7k 涨到 30.1k（非缓存 16.6k + cache read 13.4k）；再 webfetch 45.8KB，下一步非缓存 input 40.6k、总请求 96.5k。一个简单问答最后累计 97k 非缓存 input + 129k cache read。

**③ reasoning 被回放**

`packages/core/src/session/runner/to-llm-message.ts:174-185`：同一模型下，历史 reasoning 作为 `reasoning` part 回放；`packages/ai/src/protocols/openai-chat.ts:475-512` 会把它降级成 `reasoning_content` 再发回去。

历史里累计 46M chars reasoning。每一步都在为之前的“思考过程”重复付费，而且旧 reasoning 会强化模型原来的思路，正是“局部最优反复循环”的燃料。

**④ baseline 太大**

coding 仓库里发一句“你好”，首请求 **13,661 input tokens**；gift 里“你好”约 **5,965**。baseline 主要来自：

- 项目 `AGENTS.md`：15 KB ≈ 5k tokens（`packages/core/src/session/context.ts:155-163` 全量注入）。
- CodeMode catalog：约 2k tokens（`codemode/catalog.ts:49` 的 `INLINE_BUDGET = 2_000`）。
- 技能列表、references、环境/日期。
- 13 个 native tool definition + `execute`。

这些对 coding 有用，对“陪伴聊天”是纯开销。

**⑤ CJK token 估算偏乐观**

`packages/core/src/util/token.ts:3` 固定 `CHARS_PER_TOKEN = 4`。用真实 step 增量反推：

| 会话 | 真实 chars/token（中位） |
|---|---:|
| 友好问候（中英混合 + 工具 JSON） | 2.20 |
| opencode 设计稿 | 2.84 |
| 仓库使用方法（中文为主） | 3.10 |

也就是说，中文场景下估算**低估 23%–45%**。压缩在“估算 48k”时触发，真实可能已经 65–75k——64K 模型直接 overflow。overflow 后的压缩重试又会发大请求，形成“压缩→仍超→再压缩”的循环。

**⑥ 没有步数/进展熔断**

- `packages/schema/src/agent.ts:33`：`steps` 是可选的。
- `packages/core/src/plugin/agent.ts:56`：默认 build agent 没有设置 steps。
- `packages/core/src/session/runner/llm.ts:225`：只有显式配置了 steps 才限制。

所以本地小模型可以无限步跑下去。HFM 那个会话有 494 个 assistant step、232 次 bash、129 次 write；用户在里面说过“你不要死循环”。它不是“同一个命令重复 80 次”那种简单循环（每次 write 脚本再跑，结果在变），而是**语义上原地打转**：用户反复纠正，模型反复回到同一个错误理解。

### 3.3 两个隐形炸弹（64K 尤其致命）

**炸弹 A：未知 context 默认 200k，output 默认 32k**

`packages/schema/src/model.ts:147` 默认 `{ context: 200_000, output: 32_000 }`。本地 provider 只有在服务端报告 context 时才覆盖（`plugin/provider/local.ts:102`）。

如果 llama.cpp/Ollama/vLLM 没报告 context，opencode 会以为有 200k：
- 自动压缩几乎不会触发；
- `outputLimit` 会允许最多 32k 输出；
- 实际 64K 的服务端先拒绝，再进入 overflow 压缩。

gift 的 `llamacpp/DeepSeek-V4-Pro` 配了 `context: 65536`，但没配 `output`，所以 output 仍是默认 32k。

**炸弹 B：64K 下预算组合过紧**

- `compaction.ts:128-134`：reserve = max(15% window, 16k)。64K → 16k，ceiling = 49,536。
- `compaction.ts:261`：默认 keep = 15,000。
- `compaction.ts:138`：`SUMMARY_OUTPUT_FLOOR = 32_000`，摘要请求最高可要 32k 输出。
- 在 ceiling 附近，`outputLimit` 只剩约 14.5k。

结果：baseline 6–13k + keep 15k + 摘要 + 新工具结果，很容易再次越过 ceiling。压缩不是“降到舒适区”，而是“勉强降到阈值边缘”，下一步又触发。

### 3.4 成本与 token 的区别

- 云端 + prompt cache：86% 是 cache read，账单远小于 token 数；真正的浪费是 cache miss、overflow 重试、压缩重试。
- 本地模型：没有 cache，每一步都是完整 prefill；token 数就是延迟和显存压力。
- 所以优化目标要分开：
  - **云端**：减少 cache miss 和重试，保持稳定前缀；
  - **本地/小窗口**：减少绝对 token 数，每一步都裁剪。

---

## 4. 64K 小模型为什么会“同一句话反复循环”

### 4.1 三类循环，要分别处理

| 类型 | 表现 | 现有机制 | 需要 |
|---|---|---|---|
| 输出退化 | 同一句/同一段在一条回复里反复出现 | 无 | 流式重复检测 + 截断 + 纠正 |
| 工具循环 | 同一 tool + 同一 input 反复调用，结果不变 | 无（只有 max steps） | 调用指纹 + 状态版本 + 缓存结果 |
| 语义打转 | 用户反复纠正，模型反复回到同一错误理解 | 只有压缩摘要 | 约束卡 + 失败清单 + 无进展熔断 |

参数（temperature/top_p/repetition_penalty）只能缓解第一类，解决不了第二、三类。用户已经试过参数，方向是对的，但不够。

### 4.2 现有代码为什么接不住

1. **没有流式质量检测**：`step.ts` 只是把 provider 事件发布出去，没有观察重复 n-gram。
2. **没有调用指纹**：工具执行前不比对历史调用。
3. **没有“进展”定义**：runner 不知道这一步是否带来了新信息，只知道 step 序号。
4. **reasoning 回放强化旧思路**：模型每一步都看到自己之前的推理，容易沿着同一条错误路径继续。
5. **压缩太晚**：64K 下估算又偏低，模型经常在“快溢出”的状态工作，注意力被稀释，更容易退化。
6. **baseline 太大**：小模型被大量无关工具/ instructions 分散注意力，指令跟随更差。
7. **默认无步数上限**：一旦进入循环，没有硬止损。

### 4.3 真实案例

- **HFM 抵消数分析**（494 steps，220M 请求 token，其中 217M 是 cache read）：用户多次纠正“HFM 侧是对的”“只缺某几笔”“你不要死循环”，模型仍反复回到同一套解释。不是上下文丢了（这个模型窗口很大、几乎没压缩），而是**约束没有以高显著度的方式反复出现**，加上旧 reasoning 不断把思路拉回去。
- **gift 的 Greeting 会话**（505k input，约 30 个 assistant step）：从 4.1k 开始，随着聊天和 websearch 涨到 30.6k。每天一个 home session、没有压缩，主动搭话越多，后半天每一步越贵。64K 模型会在一天中途溢出。

---

## 5. 重设计建议

### 5.1 总览

```
durable transcript (event-sourced, 不变)
        │
        ├─ TaskState / Constraint Card  ← 每轮更新，始终放 system 前部
        │
        ├─ History Projection            ← 按预算裁剪后的历史视图
        │     ├─ recent turns (verbatim)
        │     ├─ tool results (last K verbatim, older elided)
        │     └─ reasoning (只在必要时保留)
        │
        ├─ Toolset Profile               ← minimal / coding / chat
        │
        └─ System Prompt + Instruction Digest (按预算)
                 │
                 ▼
          Budgeted Model Request
                 │
                 ▼
          Loop Guard (stream + step)
```

核心原则：**durable transcript 保留一切；模型请求只发送“这一步需要的那一部分”。** 压缩从“唯一控制”降级为“最后手段”。

### 5.2 Model Profile：把模型能力变成显式策略

在 `Model.Info` 之上派生一个 profile（可配置覆盖）：

```ts
type ModelProfile = {
  tier: "tiny" | "small" | "standard" | "large"
  context: number
  outputCap: number
  charsPerToken: number        // 从真实 usage 校准
  cache: "stable" | "none"
  reasoningReplay: "same-model" | "latest" | "none"
  tools: "chat" | "minimal" | "coding" | "full"
  codemode: boolean
  instructionsBudget: number
  toolResultBudget: number
  keepTokens: number
  maxSteps: number
  maxNoProgressSteps: number
}
```

自动分档：

| 档位 | context | 建议 |
|---|---:|---|
| tiny | < 32k | 只读/聊天，单工具，output ≤ 2k |
| small | 32k–100k | minimal 工具，output ≤ 4–8k，keep ≤ 8k |
| standard | 100k–400k | coding 工具，output ≤ 16k，keep ≤ 15k |
| large | > 400k | 当前行为，可保留更多历史 |

关键：**profile 是预算策略，不是“模型笨”的标签**。64K 的强模型也需要小预算。

### 5.3 每步预算（Budget Governor）

请求前计算：

```
window        = model.context            // 必须可信，未知时保守
reserve       = max(outputCap, 0.15 * window)
inputBudget   = window - reserve
systemBudget  = min(0.15 * inputBudget, 4k)
toolsBudget   = min(0.15 * inputBudget, 4k)
stateBudget   = min(0.10 * inputBudget, 1k)
historyBudget = inputBudget - system - tools - state
```

裁剪顺序（从最不重要的开始）：

1. 旧工具结果 → 一行摘要（路径 + 范围 + 大小 + 完整输出位置）
2. 旧 reasoning → 删除（或只保留最近一步）
3. 旧 assistant 正文 → 只保留最终结论/关键决策
4. 旧用户消息 → 保留最近 N 条 + 约束卡里的原文
5. 仍超 → 触发确定性裁剪 / 压缩

**不要等 provider 报 overflow。** 在本地估算超过 90% 时就主动裁剪；overflow 只作为最后兜底。

### 5.4 工具输出经济

三类预算：

1. **单次上限**：按窗口动态计算，例如 `min(8KB, 4% * window)`；64K 约 6–8KB，200K 约 20KB。
2. **预览/展开**：默认返回前 N 行 + 后 M 行 + “完整内容在 `<path>`，用 offset 继续”；不要默认 2000 行。
3. **老化**：只保留最近 K 个工具结果原文（small K=2，coding K=4），更早的变成一行摘要；文件被修改过的保留 diff 摘要。

对具体工具：

| 工具 | 建议 |
|---|---|
| `read` | 默认 200–400 行或 8KB；head+tail；明确 next offset；大文件先给符号/目录摘要 |
| `grep` | 默认 limit 50，结果按文件分组；超过 50 条给“缩小范围”提示 |
| `websearch` | 默认只返回 top 5 的 title/url/300 字摘要；正文交给 `webfetch` |
| `webfetch` | 默认 8KB + 完整内容落盘；不要把 45KB 页面直接塞进上下文 |
| `bash` | 已经是 tail + 文件路径，保持；失败时优先给 stderr 最后 50 行 |

`SessionRecentText` 已经有一个 1250 字的工具输出截断（`recent-text.ts:6`），可以把它提升为“老化后的工具结果”的统一格式，而不是只用于压缩摘要。

### 5.5 压缩重设计

1. **先确定性裁剪，再 LLM 摘要**：如果删旧工具结果/reasoning 就能回到预算内，不调用摘要模型。
2. **更早触发**：small 档 reserve 20%、keep 10% 窗口；64K → ceiling 约 52k、keep 约 6.5k。
3. **摘要输出封顶**：small 档 1.5–2k tokens，不要沿用 32k 的摘要输出上限。
4. **压缩后验证**：`summary + keep + baseline + tools < ceiling`；不满足就继续裁 keep，而不是下一步再压。
5. **摘要模板加两节**：
   - `## User Corrections`：用户最近的原话纠正，逐条保留；
   - `## Failed Approaches`：试过且失败的做法，明确“不要重复”。
6. **压缩风暴保护**：连续两次压缩没有把估算降到 ceiling 的 80% 以下，就停止自动压缩，改用确定性裁剪 + 状态卡，避免每两步压一次。

### 5.6 Loop Guard（小模型的核心保底）

#### A. 输出退化检测（流式）

- 维护 text/reasoning 的滑动窗口（最近 2–4k 字符）。
- 触发条件（任一）：
  - 同一非空行连续出现 ≥ 3 次；
  - 同一 60–120 字符片段在窗口内重复 ≥ 4 次；
  - 最近 300 token 的唯一 token 比例 < 0.35。
- 触发后：
  - 立即停止流（不再发布后续 delta）；
  - 持久化时只保留第一次出现的内容，并标记 `degenerate`；
  - 注入一条 synthetic：“你开始重复了。停下。用一段话复述当前状态；如果目标不清楚，直接问用户。”
  - 第一次：允许继续一步；第二次：结束本轮，给状态卡。

#### B. 工具循环检测（执行前）

- 指纹 = `tool name + canonical JSON(input)`。
- 只有当“指纹相同 + 自上次调用以来没有状态变化 + 结果 hash 相同”才判定为循环。
- 状态变化包括：新用户消息、文件写/编辑、todo 变化、工具输出 hash 变化。
- 判定后：
  - 不重复执行，返回缓存的短结果 + “这一步和 step X 相同，结果不会变；换方法或基于已有结果继续。”
  - 连续两次 → 强制 `toolChoice: none` 一步，要求模型用文本总结。

> 注意：HFM 会话里 81 次写 `db_probe.py` + 80 次运行是**有状态变化**的迭代，不能被简单指纹拦截。所以“状态版本”是必须的。

#### C. 无进展检测（每步后）

定义“有进展”为任一：
- 新用户输入；
- 新文件修改；
- 新的工具输出 hash；
- 新的文件路径/范围；
- todo 变化；
- 非重复的最终文本。

连续 3 步无进展 → 生成状态卡并停止，不再让模型自由发挥：

```
目标：…
已确认：…
已尝试且失败：…
当前卡点：…
需要你确认的一个问题：…
```

#### D. 约束卡（语义打转的解药）

- 每一步把“最近 3 条用户消息”的原文（截断到 300 字/条）放到 system 前部，标签 `Latest user constraints`。
- 检测到纠正词（“不是”“我是说”“别”“重点是”“我说过”“又”）时：
  - 在约束卡里标注 `CORRECTION`；
  - 重置无进展计数；
  - 注入一条 synthetic：“用户刚纠正了你。不要重复上一种做法；先说明你理解的差异，再行动。”
- 成本约 200–400 tokens/步，但能显著减少几百步的语义打转。

#### E. 硬预算

- `maxSteps`：small 档 30–40，standard 80–100。
- `maxTurnTokens`：例如 6× window；超过即停，给状态卡。
- 单次输出上限：small 2–4k，coding 8–16k。

### 5.7 提示词/工具分层

| 场景 | system | tools | 说明 |
|---|---|---|---|
| companion home | 1–1.5k | remember/recall/project_brief/schedule/websearch/webfetch/read | 不加载 coding instructions、CodeMode、skills |
| work project | 当前 coding 配置 | 当前工具集 | 保留完整能力 |
| tiny local | < 1k | read/grep/glob/edit/write/shell/question/todo | 关闭 CodeMode、subagent、skills |
| small local | 2–3k | minimal + websearch/webfetch | 单步最多 1 个工具调用 |

gift 已经有 `isHome`（私有 home vs 工作项目）和独立的 companion plugin，这个分层可以自然落地：home 用 `companion` agent，工作项目用 `build` agent。

### 5.8 可观测性

先在服务端加一个轻量事件（ephemeral 即可）：

```
session.context.sampled {
  window, input, outputReserve,
  breakdown: { system, tools, state, user, assistant, reasoning, toolResults, media },
  calibration: charsPerToken,
  action: "none" | "trimmed" | "compacted"
}
```

UI 在 composer/status 显示一条 context bar；hover 看分解；超过 75%/90% 变黄/红。日志在超过 50% 窗口时打一行“top 3 tools by size”。

没有这个，用户只能看到会话总 token，无法知道“这一次 read 就花了 18k”。

---

## 6. 分阶段落地

### P0：1–2 天，先止血（不改架构）

- 本地模型未知 context 不再默认 200k：保守 32k，并提示用户配置。
- `output` 默认按 `min(8k, context/8)`，不要让 64K 模型请求 32k。
- `Token.estimate` 支持 CJK/代码分档，或直接用最近一次 measured usage 校准。
- `ToolOutput` 上限从 50KB 降到动态预算（small 6–8KB）。
- `websearch` 默认 top 5 + 摘要，不再拼全文。
- 同一模型回放 reasoning 改为可配置，small 档默认不回放。
- 默认 `maxSteps`：small 40，standard 100。

预期：64K 模型 overflow 次数大幅下降；单步工具成本降 50–80%。

### P1：3–5 天，预算层

- ModelProfile + Budget Governor。
- 工具输出老化（last K verbatim, older elided）。
- 压缩参数按窗口缩放；摘要输出封顶；压缩后验证。
- context bar / 每请求分解日志。
- gift home 使用 companion profile（小 system + 小工具集）。

预期：长会话每一步的 input 从数百 k 降到几十 k；gift baseline 从 6k 降到 1.5k 左右。

### P2：1–2 周，鲁棒性

- 流式输出退化检测 + 截断。
- 工具调用指纹 + 状态版本 + 缓存结果。
- 无进展检测 + 状态卡。
- 约束卡 + 用户纠正注入。
- 压缩模板增加 `User Corrections` / `Failed Approaches`。
- 压缩风暴保护。

预期：小模型“同一句话循环”“反复调用”“语义打转”都有硬止损；最坏情况是一轮结束并给用户一个清晰的状态卡，而不是无限烧 token。

---

## 7. 需要拍板的问题

1. **优先级**：先做 P0 止血（省钱/防 overflow），还是先做 P2 的循环熔断（体验）？我建议 P0 先上，因为 64K 的 overflow 本身就会触发循环。
2. **改动边界**：预算层和 Loop Guard 放 core（所有客户端受益），还是先只在 gift/companion 层做？我建议预算层放 core，companion profile 放 gift。
3. **64K 默认策略**：是否接受“未知 context 按 32k 保守处理、output 默认 8k、steps 默认 40”？这会让一些本来能跑的大窗口模型变保守，但可以配置覆盖。
4. **reasoning 回放**：coding 会话是否保留同模型 reasoning？我建议“最近一步保留，历史不回放”；如果某些 provider 的工具连续性依赖 reasoning，再用 profile 单独打开。
5. **循环处理策略**：第二次检测到循环时，是“停止并给状态卡 + 问用户”，还是“自动换策略重试一次”？我建议默认停止并问，避免在错误方向上继续烧。
6. **gift 分层**：home 是否接受一个明显更小的 companion agent（没有 edit/write/shell/codemode）？工作项目仍然用完整 build agent。

---

## 8. 关键代码位置

| 主题 | 位置 |
|---|---|
| 工具输出上限 | `packages/core/src/tool-output.ts:13-14` |
| read 默认 2000 行 | `packages/core/src/tool/plugin/read.ts:44` |
| webfetch 5MB 内部上限 | `packages/core/src/tool/html-markdown.ts:50` |
| websearch 拼接全文 | `packages/core/src/tool/plugin/websearch.ts:153-164` |
| reasoning 回放 | `packages/core/src/session/runner/to-llm-message.ts:174-185` |
| OpenAI reasoning 降级 | `packages/ai/src/protocols/openai-chat.ts:475-512` |
| token 估算 | `packages/core/src/util/token.ts:3` |
| 压缩 reserve/floor/keep | `packages/core/src/session/compaction.ts:128-138, 261, 1133-1141` |
| 默认 200k/32k | `packages/schema/src/model.ts:147` |
| 本地模型 context 覆盖 | `packages/core/src/plugin/provider/local.ts:102` |
| 默认 agent 无 steps | `packages/core/src/plugin/agent.ts:56` |
| step 限制判断 | `packages/core/src/session/runner/llm.ts:225` |
| 压缩工具输出截断（可复用） | `packages/core/src/session/recent-text.ts:6` |
| instructions 全量注入 | `packages/core/src/session/context.ts:155-163` |
| companion 系统注入 | `packages/desktop/resources/companion/index.js:419-446` |

---

## 9. 一句话总结

现在的核心流程是“**有记忆，但没有工作记忆**”：所有历史都同等重要地反复发送，直到塞不下才压缩；小模型在这种压力和旧 reasoning 的回放下，很容易进入局部最优。

把它改成“**durable transcript + 每步预算投影 + 循环熔断**”，功能不用重写，成本和稳定性会有一个数量级的改善。
