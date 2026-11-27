# companion 安全护栏误判正常命令（2026-11-27）

## 现象

用户反馈：下面这条只读的 git 查询被拦了。

```
git log --oneline -6 -- apps/api/views/adjusting_entry_view.py; git log -1 --format="%h %ad %s" -L 65,80:apps/api/views/adjusting_entry_view.py
```

报错：`安全策略：拒绝执行删除、格式化、关机等危险 shell 命令。`

命令本身只有 `git log` / `git log -L` 和 `Select-Object -First`，不写、不删、不格式化任何东西。

## 原因

`packages/desktop/resources/companion/index.js` 的守卫是一条纯词边界正则：

```js
const destructive =
  /\b(rm|rmdir|del|erase|rd|unlink|shred|format|diskpart|mkfs|fdisk|bcdedit|shutdown|restart-computer|stop-computer|remove-item|clear-content)\b|git\s+(clean|reset\s+--hard)|find\b[^\n]*-delete|truncate\s+-s\s*0/i
```

`--format="%h %ad %s"` 里的 `format` 被 `\bformat\b` 命中（`-` 和 `=` 都是非单词字符，两侧恰好都有词边界）。它只判断**词是否出现**，不判断这个词处在命令的什么位置，于是凡带这些字的正常命令都会被拦。

实测（16 条常见命令，用旧正则跑）：**15 条被拦**，其中只有 3 条是真的危险。

| 命令 | 旧守卫 | 应判 |
| --- | --- | --- |
| `git log --format="%h %ad %s"` | 拦 | 放行 |
| `docker ps --format "{{.Names}}"` | 拦 | 放行 |
| `npm run format` | 拦 | 放行 |
| `docker run --rm hello` | 拦 | 放行 |
| `grep -rn "del" src/` | 拦 | 放行 |
| `cat model.del` | 拦 | 放行 |
| `git clean -n`（dry run） | 拦 | 放行 |
| `format D: /fs:ntfs` | 拦 | 拦 ✅ |
| `rm -rf build` | 拦 | 拦 ✅ |
| `git clean -fdx` | 拦 | 拦 ✅ |

代价不只是被拦一次：模型会改写成别的写法、重试、或者绕道用 trash，每次都是一轮额外开销。用户明确说这是缺陷。

## 改法

新增 `packages/desktop/resources/companion/shell-guard.js`，把「词出现」换成「程序被调用」：

- **只在命令能开始的位置算数**：文本开头、`| ; & 换行 ( " ' $(` 之后。所以 `--rm`、`--format=`、路径里的 `del` 都不算。
- **跳过包装程序**：`sudo` / `env` / `command` / `nohup` / `time` / `busybox` 之后仍能识别真正的命令。
- **真正被调用还需操作数**：开关（`-rf`、`--recursive`）+ 至少一个 `\s+` 分隔的操作数。`rm -rf build` 命中，`docker run --rm hello` 不命中。
- **`git` 单独判**：`git rm`、`git clean`（排除 `-n` / `-nd` / `--dry-run`）、`git reset --hard`。动词才是破坏点，不在这里的 `git log` / `git status` 自然放行。
- 保留 `find -delete` / `find -exec rm` / `truncate -s 0` / `xargs rm`。

`mkfs.ext4` 这类程序名带后缀的，用 `(?:\.\w+)?` 兼容。

`index.js` 只改两处：加一行 `import { isDestructive } from "./shell-guard.js"`，把 `if (destructive.test(...))` 换成 `if (isDestructive(...))`。其余逻辑、日志、错误文案都没动。

## 验证

`packages/desktop/resources/companion/shell-guard.test.ts`，41 条：

- 18 条应放行：报告的命令、`git log --pretty=format`、`docker ps --format`、`npm run format`、`docker run --rm`、`model.del`、`grep del`、`git clean -n/-nd/-fdn/--dry-run`、`git reset --soft`、`Format-Table`、路径里的 `rm`、`npx rimraf`、`./gradlew clean`
- 23 条应拦截：`rm -rf`、`del`、`rd`、`erase`、`format D:`、`mkfs.ext4`、`diskpart`、`shutdown`、`Remove-Item`、`sudo rm`、`sh -c "rm -rf /tmp"`、`cd src; rm -rf build`、`true && rm`、换行分隔、`xargs rm`、`git rm`、`git clean -fdx`、`git -C repo clean -fd`、`git reset --hard`、`find -delete`、`find -exec rm`、`truncate -s 0`

```
bun test resources/companion/shell-guard.test.ts  →  41 pass, 0 fail
```

另外用一个脚本确认插件本身还能加载：`plugin.id === "phila.companion"`、`setup` 是函数，且三条历史误报命令都放行。

## 注意

- **必须重启 OpenCode 才生效**：插件在主进程启动时加载，改文件不会热更新。验证时我用 `--format=esm` 的命令仍被拦，就是因为跑着的是旧实例。
- 打包需要重出一次 `phila-gift-win-x64.exe`（companion 通过 `electron-builder.config.ts` 的 `extraResources` 打进 `resources/companion`）。
- 判定放松后**确实更宽**：`rm` 必须有操作数才算危险，`rm` 单独一行不会拦（本来也不会删东西）。这是有意的取舍。
