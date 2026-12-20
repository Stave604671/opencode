# 历史会话回复落款：处理时间改为整轮耗时，并追加响应速度

日期：2026-12-20
渠道：gift（PhilaGift）

## 需求

用户原话（`ses_da4b804b8ffdqfFrtUTpjbr6Gw` seq 1468）：

> 下一个需求，就是鼠标在挪动到历史会话的时候，会话的左下角会记录模型名称，还有处理这个会话的时间，这个，没有问题，但是这个时间处理的有点粗糙，我看着，不准，似乎是最后一次请求的时间。以及，我希望那个位置在时间的后面，再加一个响应速度，具体多少token/s

## 定位

- 显示位置：回复正文悬停时左下角的 `text-part-meta`，由 `packages/session-ui/src/message/message-content.tsx` 的 `AssistantTextContent` 渲染，内容为 `Agent · Model · 耗时`。
- 旧耗时算法在 `packages/session-ui/src/timeline/session-timeline-row.tsx` 的 `duration(userMessageID)`：取 `assistantMessagesByParent.get(userMessageID)` 里最大的 `time.completed` 减去该 user 消息的 `time.created`。
  - `assistantMessagesByParent` 把一条执行里所有 assistant 都挂到**最后一个** user 消息上。用户在中途插话（steer）时，最后一个 user 是插话那条，耗时变成「插话时刻 → 结束」，看起来就像最后一次请求的时间，而不是整段处理时间。
  - 巨型单轮在分页后找不到开头 user 消息时直接返回 `null`（不显示时间）。
- 可复用的整轮口径已经存在：`packages/util/src/session-turn.ts` 的 `SessionTurn.duration` / `SessionTurn.tokensPerSecond`（TUI 回复落款与 debug bar 已在用）。标记时代从上一 idle 之后的第一条 prompt 起算，跨过 steer；legacy 会话取最近一条 user/synthetic。吞吐按该轮每一步的 `streamed - created` 加权，累加 `output + reasoning`，不含工具执行时间。

## 改动

| 文件 | 改动 |
| --- | --- |
| `packages/util/src/session-turn.ts` | 导出 `SessionTurn.input()`，返回开始该轮的 prompt（未加载到则 `undefined`）；`duration` 复用它 |
| `packages/session-ui/src/timeline/projection.ts` | 响应式投影暴露 `sessionMessages` accessor |
| `packages/session-ui/src/timeline/session-timeline-row.tsx` | 用 `SessionTurn` 计算落款指标：从该轮起始 prompt 到该轮最后一个 completed 的 assistant；`legacy` 做成共享 memo；partial leading turn 或缺失开头 prompt 时传 `null`，不再退化成单步耗时 |
| `packages/session-ui/src/message/current-message.tsx`、`message-content.tsx` | 透传 `turnTokensPerSecond`，在耗时后追加 `xx.x tok/s`，数字按 locale 格式化（一位小数），移动端同样保留 |
| `packages/ui/src/i18n/en.ts` | 新增英文源串 `ui.message.tokensPerSecond: "{{rate}} tok/s"` |
| `packages/util/src/session-turn.test.ts` | 增加 `SessionTurn.input()` 用例 |
| `packages/session-ui/src/timeline/timeline-row.stories.tsx` | interruption 场景补 tokens/streamed；新增 `steer` 场景（跨 steer 的一轮应显示 7s / 15.0 tok/s） |
| `packages/session-ui/component-tests/session-timeline-mobile.spec.ts` | 落款断言追加 `20.0 tok/s` 与分隔符；新增 steer 场景断言 |

## 验证

- `packages/util`：`bun test src/session-turn.test.ts` → 8 pass；`bun typecheck` 通过。
- `packages/session-ui`：`bun test src` → 317 pass；`bun typecheck` 通过。
- 组件测试（本机缺 Playwright 浏览器，用系统 Chrome 的临时配置 `.workbuddy/pw.chrome.config.ts`）：
  - `session-timeline-mobile.spec.ts` → 6 pass（含新增 steer 用例；修复前该用例会显示 3s 且无 tok/s）。
  - `session-message-projection.spec.ts`、`session-timeline.spec.ts`、`session-lifecycle.spec.ts` → 29 pass。
- 根 `bun run check` 通过（见提交后记录）。
- 数据库核对：`问候` 52.8s / 27.1 tok/s、`mineru 模块使用位置评估` 210.0s / 36.3 tok/s；steer 场景按上一 idle 起算，不再从插话时刻起算。

## 未决问题

- 分页后开头 prompt 未加载的超长单轮（例如 431 步那轮，初始 20 条 + 最多 3 页仍是半截）仍不显示时间与 tok/s（与修复前一致）；若要显示需继续向后加载或由服务端提供轮次起点。
