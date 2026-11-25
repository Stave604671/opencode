# fork 上的 upstream 清理作业天天失败（2026-11-25）

## 现象

邮箱每天收到 GitHub Actions 失败通知：

```
[Stave604671/opencode] Run failed: triage-close-prs - dev (bf18183)
triage-close-prs: All jobs have failed
```

抓 fork 的 runs：

| run | workflow | 结果 |
| --- | --- | --- |
| 45549522306 | triage-close-prs | failure（24 秒） |
| 45543746449 | triage-compliance-close | success |
| 45389040834 | triage-close-issues | success（11-24 那次） |

## 原因

`script/github/close-prs.ts` 把 `defaultRepo` 写死成 `anomalyco/opencode`：

```ts
const defaultRepo = "anomalyco/opencode"
```

而 workflow 不传 `--repo`，所以 fork 的定时任务在拿 fork 的 `github.token` 去查**上游**仓库的 GraphQL：

```graphql
repository(owner: "anomalyco", name: "opencode") { pullRequests(...) }
```

令牌读不到上游 → `repository` 返回 `null` → `page.repository.pullRequests` 抛 TypeError，24 秒内结束。属于必然失败，不是偶发。

`triage-close-issues` 同样写死 `const repo = "anomalyco/opencode"`，是同一类问题（11-24 那次成功也可能是上游令牌范围变化，行为不可靠）。

**顺带一个隐患**：脚本在 `--execute` 下会真的给 PR 留言、关闭、打 `automated-pr-cleanup` 标签，而定时触发就自动带上 `--execute`。如果哪天 fork 的 token 有上游写权限，这条流水线会关掉上游真实的 PR。

## 改动

给两个作业加上游仓库守卫，跟 `nightly-beta.yml` 的既有写法一致：

```yaml
jobs:
  close:
    if: github.repository == 'anomalyco/opencode'
    runs-on: ubuntu-latest
```

- `.github/workflows/triage-close-prs.yml`
- `.github/workflows/triage-close-issues.yml`

在 fork 里这两个作业直接变 **skipped**，不再产生失败邮件；在上游行为完全不变。`triage-compliance-close` 用的是 `context.repo`（仓库自身），在 fork 里正常运行，不动。

## 验证

- 两文件 `if` 缩进在 `close:` 下、与 `runs-on` 同级，无 tab
- 下一次 `0 22 * * *` / `0 2 * * *` 定时触发应显示 skipped（需等一个周期确认）

## 遗留

日志接口需要 admin 才能下载（`403 Must have admin rights`），本机也没有 `gh`，所以失败栈是**推断**（硬编码上游仓库 + 24 秒失败 + 0 个 open PR 时 `selected.length === 0` 提前返回，都不指向别的路径），没有拿到原始报错行。
