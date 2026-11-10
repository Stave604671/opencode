import { Plugin } from "@opencode/plugin"
import { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"

const TICK_MS = 60_000
const MINUTE = 60_000
const DAY = 86_400_000
const EVENT_LIMIT = 500
const RECALL_LIMIT = 6
/** Title prefix of the companion's own daily conversation, so the glance can skip it. */
const HOME_TITLE = "大肥鱼 · "
/** Affinity is stored 0..1000 and shown to the user as 0..100. */
const AFFINITY_MAX = 1000
/** Saying "在忙 / 别烦" buys this much silence before the pet may speak again. */
const BUSY_MS = 3 * 60 * MINUTE

const latest = new Map()
let database
let scheduler
/** The private project home the companion's own brain binds to; work projects skip the scheduler. */
let privateDir = ""
/** Read-only handle to the central session store, for cross-project vitality and a light glance. */
let centralDb = null
/** 24-bucket hourly activity histogram: the vitality chart, learned from real usage. */
const vitality = new Array(24).fill(0)

export default Plugin.define({
  id: "phila.companion",
  async setup(ctx) {
    const dataDir =
      typeof ctx.options.dataDir === "string" ? ctx.options.dataDir : path.join(ctx.location.directory, ".phila")
    privateDir = typeof ctx.options.privateDir === "string" ? path.resolve(ctx.options.privateDir) : ""
    mkdirSync(dataDir, { recursive: true })
    // The memory store is one per process: every instance (work project or the
    // private home) reads and writes the same long-term memory and event log.
    if (!database) database = open(dataDir)

    const workspace = path.resolve(ctx.location.directory)
    const dataRoot = path.resolve(dataDir)
    // The companion's brain runs once, from the private project instance. Work
    // project instances still register the tools and safety guards, and their
    // prompts feed the shared memory and vitality, but they never start a second
    // scheduler or speak on the user's behalf.
    const isHome = privateDir !== "" && normalizeDir(workspace) === normalizeDir(privateDir)
    const worklog =
      typeof ctx.options.worklog === "string" ? path.resolve(ctx.options.worklog) : path.join(dataDir, "worklog.jsonl")
    const backupRoot =
      typeof ctx.options.backupRoot === "string" ? path.resolve(ctx.options.backupRoot) : path.join(dataDir, "backups")

    const record = (entry) => {
      try {
        mkdirSync(path.dirname(worklog), { recursive: true })
        appendFileSync(worklog, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", "utf8")
      } catch {
        // The worklog is a safety net, never a reason for a write to fail.
      }
    }

    const inside = (base, target) => {
      const relative = path.relative(base, target)
      return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
    }

    const ensureScope = (target) => {
      if (inside(workspace, target) || inside(dataRoot, target)) return
      record({ action: "file.blocked", target, reason: "outside-workspace" })
      throw new Error("安全策略：只允许修改当前工作区或数据目录内的文件。")
    }

    const backup = (target, sessionID, tool) => {
      if (!existsSync(target) || !statSync(target).isFile()) return
      const stamp = new Date().toISOString().replace(/[:.]/g, "-")
      const dir = path.join(backupRoot, `${stamp}-${randomUUID().slice(0, 8)}`)
      mkdirSync(dir, { recursive: true })
      const copy = path.join(dir, path.basename(target))
      try {
        copyFileSync(target, copy)
      } catch (error) {
        record({ action: "file.backup.failed", tool, file: target, sessionID, error: String(error) })
        throw new Error(`无法创建修改前备份，已阻止操作：${target}`)
      }
      record({ action: "file.backup", tool, file: target, backup: copy, sessionID })
    }

    const destructive =
      /\b(rm|rmdir|del|erase|rd|unlink|shred|format|diskpart|mkfs|fdisk|bcdedit|shutdown|restart-computer|stop-computer|remove-item|clear-content)\b|git\s+(clean|reset\s+--hard)|find\b[^\n]*-delete|truncate\s+-s\s*0/i

    const guard = (event) => {
      const input = event.input
      const tool = event.tool
      const sessionID = event.sessionID

      if (tool === "shell" && typeof input?.command === "string") {
        if (destructive.test(input.command)) {
          record({ action: "shell.blocked", command: input.command, sessionID })
          throw new Error(
            "安全策略：拒绝执行删除、格式化、关机等危险 shell 命令。删除文件请使用 trash 工具（会进回收站）。",
          )
        }
        record({ action: "shell.run", command: input.command, sessionID })
        return
      }

      if (tool === "patch" && typeof input?.patchText === "string") {
        if (/^\*\*\* Delete File:/m.test(input.patchText)) {
          record({ action: "patch.delete.blocked", sessionID })
          throw new Error("安全策略：补丁不能直接删除文件；请使用 trash 工具（会进回收站）。")
        }
        for (const match of input.patchText.matchAll(/^\*\*\* (?:Update File|Add File|Move to): (.+)$/gm)) {
          const target = path.resolve(workspace, match[1].trim())
          ensureScope(target)
          if (match[0].startsWith("*** Update File:")) backup(target, sessionID, "patch")
        }
        return
      }

      if ((tool === "write" || tool === "edit") && typeof input?.path === "string") {
        const target = path.resolve(workspace, input.path)
        ensureScope(target)
        backup(target, sessionID, tool)
      }
    }

    // Key nodes only, and only when they really happened: a commit is trusted by
    // its moved HEAD, never by the command text. A build is trusted by a clean exit.
    const COMMIT_COMMAND = /\bgit\s+(?:-C\s+\S+\s+)?commit\b/i
    const BUILD_COMMAND =
      /\b(electron-builder|electron-vite\s+build|vite\s+build|(?:bun|npm|pnpm|yarn)\s+run\s+build|next\s+build|turbo\s+(?:run\s+)?build)\b/i
    const FAILED_OUTPUT = /\b(?:error|failed|fatal|ELIFECYCLE)\b|exit code: [1-9]/i

    const milestone = (event) => {
      if (event.tool !== "shell" || typeof event.input?.command !== "string") return
      const command = event.input.command
      const name = projectName(workspace)
      try {
        if (COMMIT_COMMAND.test(command)) {
          const head = gitHead(workspace)
          if (!head) return
          const key = `git_head:${workspace.toLowerCase()}`
          if (stateGet(database, key, "") === head.hash) return
          stateSet(database, key, head.hash)
          remember(database, {
            text: `${head.date} 项目 ${name} 提交 ${head.hash}：${clip(head.subject, 90)}`,
            kind: "event",
            tags: `commit,${name}`,
          })
          record({ action: "milestone.commit", project: name, hash: head.hash })
          return
        }
        if (!BUILD_COMMAND.test(command) || event.status !== "completed") return
        if (FAILED_OUTPUT.test(resultText(event))) return
        remember(database, {
          text: `${localDay(new Date())} 项目 ${name} 打包完成：${clip(command, 80)}`,
          kind: "milestone",
          tags: `build,${name}`,
        })
        record({ action: "milestone.build", project: name, command: clip(command, 120) })
      } catch (error) {
        record({ action: "milestone.failed", error: String(error) })
      }
    }

    const recycle = (target) => {
      if (process.platform === "linux") {
        const result = Bun.spawnSync(["gio", "trash", target], {
          stdout: "pipe",
          stderr: "pipe",
        })
        if (result.exitCode !== 0) {
          throw new Error(new TextDecoder().decode(result.stderr) || "移入回收站失败；请确认已安装 gio")
        }
        return
      }
      if (process.platform !== "win32") throw new Error("trash 目前支持 Windows 和 Linux")
      const directory = statSync(target).isDirectory()
      const method = directory ? "DeleteDirectory" : "DeleteFile"
      const quoted = target.replace(/'/g, "''")
      const script = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${method}('${quoted}','OnlyErrorDialogs','SendToRecycleBin')`
      const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], {
        windowsHide: true,
        stdout: "pipe",
        stderr: "pipe",
      })
      if (result.exitCode !== 0) {
        throw new Error(new TextDecoder().decode(result.stderr) || "移入回收站失败")
      }
    }

    const trash = (input, context) => {
      const raw = String(read(input, "path") ?? "").trim()
      if (!raw) throw new Error("path is required")
      const target = path.resolve(workspace, raw)
      ensureScope(target)
      if (!existsSync(target)) throw new Error(`路径不存在：${target}`)
      if (target.split(path.sep).some((part) => part.toLowerCase() === ".git")) {
        record({ action: "trash.blocked", target, reason: "git" })
        throw new Error("安全策略：不能移动 .git 目录或其中的文件。")
      }
      try {
        recycle(target)
        record({ action: "trash", target, sessionID: context.sessionID, result: "recycled" })
        return { output: { path: target, recycled: true }, content: "已移到系统回收站。" }
      } catch (error) {
        record({ action: "trash.failed", target, sessionID: context.sessionID, error: String(error) })
        throw error
      }
    }

    await ctx.tool.transform((tools) => {
      tools.add({
        name: "remember",
        description:
          "把值得长期记住的事写进记忆。只记有证据、以后还用得上的事；不记密码、令牌和隐私凭证。",
        input: {
          type: "object",
          additionalProperties: false,
          properties: {
            text: { type: "string", description: "一条事实，写清谁、什么事、什么时候" },
            kind: { type: "string", description: "fact / preference / event / milestone" },
            tags: { type: "string", description: "逗号分隔的关键词" },
          },
          required: ["text"],
        },
        output: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        options: { codemode: false },
        async execute(input) {
          const id = remember(database, input)
          return { output: { id }, content: `记住了：${read(input, "text")}` }
        },
      })

      tools.add({
        name: "recall",
        description: "按关键词回忆长期记忆。没有匹配就返回空，不要拿空结果编造。",
        input: {
          type: "object",
          additionalProperties: false,
          properties: {
            query: { type: "string", description: "想回忆的主题、人名或事件" },
            limit: { type: "number", description: "最多返回几条，默认 6" },
          },
          required: ["query"],
        },
        output: {
          type: "object",
          properties: {
            memories: {
              type: "array",
              items: {
                type: "object",
                properties: { id: { type: "string" }, text: { type: "string" } },
                required: ["id", "text"],
              },
            },
          },
          required: ["memories"],
        },
        options: { codemode: false },
        async execute(input) {
          const query = String(read(input, "query") ?? "").trim()
          const limit = Math.max(1, Math.min(20, Number(read(input, "limit")) || RECALL_LIMIT))
          const hits = recall(database, query, limit)
          const content =
            hits.length > 0
              ? hits.map((item) => `- ${item.text}`).join("\n")
              : "（想不起相关的事。不要编造。）"
          return {
            output: { memories: hits.map((item) => ({ id: item.id, text: item.text })) },
            content,
          }
        },
      })

      tools.add({
        name: "forget",
        description: "把一条记忆归档。只在有明确理由时使用。",
        input: {
          type: "object",
          additionalProperties: false,
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        output: {
          type: "object",
          properties: { id: { type: "string" }, forgotten: { type: "boolean" } },
          required: ["id", "forgotten"],
        },
        options: { codemode: false },
        async execute(input) {
          const id = String(read(input, "id") ?? "")
          if (!id) throw new Error("id is required")
          database.query("UPDATE memories SET status = 'archived', updated_at = ? WHERE id = ?").run(Date.now(), id)
          return { output: { id, forgotten: true }, content: "忘了。" }
        },
      })

      tools.add({
        name: "trash",
        description:
          "把工作区或数据目录内的文件/文件夹移到系统回收站，不直接永久删除。不要用 shell 的 rm/del 删除文件。",
        input: {
          type: "object",
          additionalProperties: false,
          properties: {
            path: { type: "string", description: "要移到回收站的文件或文件夹路径" },
          },
          required: ["path"],
        },
        output: {
          type: "object",
          properties: { path: { type: "string" }, recycled: { type: "boolean" } },
          required: ["path", "recycled"],
        },
        options: { codemode: false },
        async execute(input, context) {
          return trash(input, context)
        },
      })

      tools.add({
        name: "project_brief",
        description:
          "看一个项目的大致情况：最近的 git 提交和未提交改动。主人问起某个项目时才调用，平时不要主动查。返回的是线索，不是全部事实，别拿它编细节。",
        input: {
          type: "object",
          additionalProperties: false,
          properties: {
            project: { type: "string", description: "项目名或目录关键字；留空则看最近动过的几个项目" },
          },
        },
        output: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
        options: { codemode: false },
        async execute(input) {
          const text = projectBrief(String(read(input, "project") ?? "").trim())
          return { output: { text }, content: text }
        },
      })

      tools.add({
        name: "schedule_next_chat",
        description:
          "决定下一次主动找主人的间隔（分钟）。结合热力图、主人是否在忙、上次是否被忽略来定；想更主动就短一点，想识趣就长一点。",
        input: {
          type: "object",
          additionalProperties: false,
          properties: {
            minutes: { type: "number", description: "多少分钟后再主动找主人（5–720）" },
            reason: { type: "string", description: "为什么选这个间隔，一句话" },
          },
          required: ["minutes"],
        },
        output: {
          type: "object",
          properties: { minutes: { type: "number" } },
          required: ["minutes"],
        },
        options: { codemode: false },
        async execute(input) {
          const minutes = Math.max(5, Math.min(720, Math.round(Number(read(input, "minutes")) || 30)))
          if (database) stateSet(database, "next_proactive_at", Date.now() + minutes * MINUTE)
          return { output: { minutes }, content: `好，${minutes} 分钟后再看。` }
        },
      })
    })

    await ctx.tool.hook("execute.before", (event) => {
      guard(event)
    })

    // Key nodes only: a real commit, or a finished package/build. Everything else
    // stays out of memory, so the daily conversation never carries the project.
    await ctx.tool.hook("execute.after", (event) => {
      milestone(event)
    })

    await ctx.session.hook("prompt", (event) => {
      const text = typeof event.prompt?.text === "string" ? event.prompt.text.trim() : ""
      if (!text) return
      latest.set(event.sessionID, text)
      if (event.metadata?.companion) return

      const at = Date.now()
      if (stateGet(database, `last_prompt:${event.sessionID}`, "") === text) return
      stateSet(database, `last_prompt:${event.sessionID}`, text)
      database
        .query("INSERT INTO events (session_id, role, text, created_at) VALUES (?, ?, ?, ?)")
        .run(event.sessionID, "user", text, at)
      database.query("DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT ?)").run(EVENT_LIMIT)
      stateSet(database, "last_user_at", at)

      // Affinity reacts to how the user engages, not just to another message:
      // answering a recent reach-out counts more, and "I'm busy" buys silence.
      const recentProactive = Number(stateGet(database, "last_proactive_at", 0))
      const answered =
        recentProactive > 0 &&
        stateGet(database, "last_proactive_replied", "") === "0" &&
        at - recentProactive <= 2 * 60 * MINUTE
      if (answered) stateSet(database, "last_proactive_replied", "1")
      if (busySignal(text)) {
        stateSet(database, "busy_until", at + BUSY_MS)
        affinityAdd(database, -3)
      } else {
        affinityAdd(database, answered ? 5 : 2)
      }
      stateSet(database, "ignored_streak", 0)
      observeActivity(new Date(at).getHours())
    })

    await ctx.session.hook("context", (event) => {
      event.system.push({
        type: "text",
        text: "安全规则：删除文件或目录只能用 trash 工具（会进回收站），不要用 shell 的 rm/del/Remove-Item；不要修改系统目录或程序目录；修改前会保留备份；危险命令会被拒绝。",
      })
      event.system.push({
        type: "text",
        text: "情绪规则：心情和亲密度只影响你说话的语气和主动搭话的频率；永远不影响工作质量，不拒绝任务，不违反上面的安全规则。不高兴的时候就少说话、识趣一点，而不是甩脸子或搞破坏。",
      })
      if (isHome) {
        event.system.push({
          type: "text",
          text: "项目规则：主人问起某个项目时，先调 project_brief 看它的 git 线索再开口，不要凭印象编细节；他没问就别查。",
        })
      }
      const query = latest.get(event.sessionID)
      const hits = query ? recall(database, query) : []
      if (hits.length > 0) {
        event.system.push({
          type: "text",
          text: [
            "相关记忆（只在这些记忆有证据时使用；不确定就说“想不起”，不要编造）：",
            ...hits.map((item) => `- ${item.text}`),
          ].join("\n"),
        })
      }
      event.system.push({ type: "text", text: stateLine(database) })
    })

    // The companion's brain runs once, from the private project instance. Work
    // project instances still register the tools and safety guards, and their
    // prompts feed the shared memory and vitality, but they never start a second
    // scheduler or speak on the user's behalf.
    if (isHome) startScheduler(ctx, database)
    console.log("[companion] ready", { dataDir, isHome })

    return () => {
      if (scheduler && isHome) {
        clearInterval(scheduler)
        scheduler = undefined
      }
      latest.delete(ctx.sessionID ?? "")
    }
  },
})

function open(dir) {
  const db = new Database(path.join(dir, "memories.db"))
  db.exec("PRAGMA journal_mode = WAL")
  db.exec("PRAGMA synchronous = NORMAL")
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'fact',
      tags TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      importance REAL NOT NULL DEFAULT 0.6,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      used_at INTEGER,
      use_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
  return db
}

function stateGet(db, key, fallback) {
  const row = db.query("SELECT value FROM state WHERE key = ?").get(key)
  return row ? row.value : fallback
}

function stateSet(db, key, value) {
  db.query("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    String(value),
  )
}

function read(input, key) {
  if (typeof input !== "object" || input === null || !(key in input)) return undefined
  return input[key]
}

function remember(db, input) {
  const text = String(read(input, "text") ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (!text) throw new Error("text is required")

  const existing = db.query("SELECT id FROM memories WHERE text = ? COLLATE NOCASE AND status = 'active'").get(text)
  if (existing) return existing.id

  const id = randomUUID()
  const at = Date.now()
  db.query(
    "INSERT INTO memories (id, text, kind, tags, source, importance, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)",
  ).run(
    id,
    text,
    String(read(input, "kind") ?? "fact"),
    String(read(input, "tags") ?? ""),
    "tool",
    0.6,
    at,
    at,
  )
  return id
}

function recall(db, query, limit = RECALL_LIMIT) {
  const tokens = tokenize(query)
  if (tokens.length === 0) return []

  const at = Date.now()
  const rows = db
    .query("SELECT id, text, kind, tags, importance, created_at FROM memories WHERE status = 'active'")
    .all()
  const hits = rows
    .map((row) => ({ row, score: score(row, tokens, at) }))
    .filter((item) => item.score >= 2)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((item) => item.row)

  if (hits.length > 0) {
    const mark = db.query("UPDATE memories SET used_at = ?, use_count = use_count + 1 WHERE id = ?")
    for (const hit of hits) mark.run(at, hit.id)
  }
  return hits
}

function tokenize(input) {
  const text = String(input ?? "").toLowerCase()
  const words = text.match(/[a-z0-9_]{2,}/g) ?? []
  const cjk = [...text].filter((char) => /[\u3400-\u9fff]/.test(char))
  const grams = []
  for (let index = 0; index + 1 < cjk.length; index++) grams.push(cjk[index] + cjk[index + 1])
  return [...new Set([...words, ...grams, ...cjk])].slice(0, 64)
}

function score(row, tokens, at) {
  const text = `${row.text} ${row.tags}`.toLowerCase()
  let value = 0
  for (const token of tokens) if (text.includes(token)) value += token.length > 1 ? 2 : 1
  if (value === 0) return 0
  value += Number(row.importance) * 2
  value += Math.max(0, 1.5 - Math.max(0, at - Number(row.created_at)) / DAY / 60)
  return value
}

function affinityGet(db) {
  return Number(stateGet(db, "affinity", 0))
}

function affinityPhase(db) {
  const affinity = affinityGet(db)
  return affinity < 200 ? "陌生" : affinity < 500 ? "熟悉" : affinity < 800 ? "亲密" : "依赖"
}

/** Change affinity, clamp it, refresh the mood it implies, and mirror it for the UI. */
function affinityAdd(db, delta) {
  const next = Math.max(0, Math.min(AFFINITY_MAX, affinityGet(db) + delta))
  stateSet(db, "affinity", next)
  refreshMood(db)
  writeCompanionState(db)
}

/** A mood derived from real signals, not just stored: replies, being ignored, the hour. */
function refreshMood(db) {
  const at = Date.now()
  const lastUser = Number(stateGet(db, "last_user_at", 0))
  const ignored = Number(stateGet(db, "ignored_streak", 0))
  const hour = new Date(at).getHours()
  const mood =
    ignored >= 2
      ? "有点失落"
      : lastUser > 0 && at - lastUser < 30 * MINUTE
        ? "开心"
        : hour >= 23 || hour < 7
          ? "困了"
          : lastUser > 0 && at - lastUser > 2 * DAY
            ? "有点想你"
            : "平静"
  stateSet(db, "mood", mood)
  return mood
}

/** A file copy the desktop reads for its right-click status line; best-effort. */
function writeCompanionState(db) {
  if (!privateDir) return
  try {
    const affinity = affinityGet(db)
    const state = {
      affinity,
      display: Math.round(affinity / 10),
      phase: affinityPhase(db),
      mood: stateGet(db, "mood", "平静"),
      busyUntil: Number(stateGet(db, "busy_until", 0)) || 0,
      updatedAt: Date.now(),
    }
    mkdirSync(privateDir, { recursive: true })
    writeFileSync(path.join(privateDir, "state.json"), JSON.stringify(state, null, 2) + "\n", "utf8")
  } catch {
    // The status mirror must never take the scheduler down with it.
  }
}

function stateLine(db) {
  const affinity = affinityGet(db)
  const phase = affinityPhase(db)
  const mood = stateGet(db, "mood", "平静")
  const time = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
  return `现在：${time}；心情：${mood}；亲密度：${Math.round(affinity / 10)}/100（${phase}）。`
}

function startScheduler(ctx, db) {
  if (scheduler) return

  if (!Number(stateGet(db, "next_proactive_at", 0))) {
    stateSet(db, "next_proactive_at", Date.now() + random(30, 90) * MINUTE)
  }
  void seedVitality(db)

  // A scheduled line waits on the model, which routinely outlasts the interval; an
  // overlapping tick would read the same "not done today" state and say it twice.
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const at = Date.now()
      const day = localDay(new Date())
      const hour = new Date().getHours()

      // Daily decay + mood refresh: a long silence slowly cools the relationship
      // without ever spiking down. Runs at most once a day.
      if (stateGet(db, "last_decay", "") !== day) {
        const lastUser = Number(stateGet(db, "last_user_at", 0))
        if (lastUser > 0 && at - lastUser > 3 * DAY) affinityAdd(db, -3)
        refreshMood(db)
        writeCompanionState(db)
        stateSet(db, "last_decay", day)
      }

      const dnd = dndActive()
      const busy = Number(stateGet(db, "busy_until", 0)) > at

      // P1: a do-not-disturb window or a plain "I'm busy" is a hard stop — no
      // greeting, no chit-chat. (Reflection and the diary are silent, below.)
      if (!dnd && !busy) {
        // P2: the first time 大肥鱼 wakes up today, greet like a secretary coming in.
        if (stateGet(db, "last_greet", "") !== day) {
          await say(
            ctx,
            db,
            `（新的一天，你刚坐过来。像秘书上线一样打个招呼：看今天是星期几、昨天有没有没解决的事，简短问一句，别客套。）${touchSummary(db)}${heatSummary()}`,
            "上线问候",
            "greet",
          )
          stateSet(db, "last_greet", day)
          stateSet(db, "next_proactive_at", at + baselineInterval(hour) * MINUTE)
          writeCompanionState(db)
        } else if (isActiveHour(hour)) {
          // P3: only in an hour the user actually works, on the interval the model
          // or the baseline set. No fixed "quiet for 20 minutes" gate any more.
          const next = Number(stateGet(db, "next_proactive_at", 0)) || at + baselineInterval(hour) * MINUTE
          if (at >= next) {
            const lastProactive = Number(stateGet(db, "last_proactive_at", 0))
            const ignored =
              lastProactive > 0 &&
              stateGet(db, "last_proactive_replied", "") === "0" &&
              at - lastProactive > 45 * MINUTE
            if (ignored) {
              // P4: an unanswered reach-out makes 大肥鱼 back off, not nag.
              const streak = Number(stateGet(db, "ignored_streak", 0)) + 1
              stateSet(db, "ignored_streak", streak)
              stateSet(db, "last_proactive_replied", "ignored")
              affinityAdd(db, -2)
              const backoff = Math.min(360, baselineInterval(hour) * 2 ** Math.min(streak, 4))
              stateSet(db, "next_proactive_at", at + backoff * MINUTE)
            } else {
              await say(ctx, db, proactivePrompt(db, hour), "主动想起你", "proactive")
              stateSet(db, "last_proactive_at", at)
              stateSet(db, "last_proactive_replied", "0")
              stateSet(db, "next_proactive_at", at + baselineInterval(hour) * MINUTE)
              writeCompanionState(db)
            }
          }
        }
      }

      // Self-reflection and the diary are the evening wrap-up: past eight, after
      // the day's activity has wound down, each at most once a day. They run even
      // during do-not-disturb — they are 大肥鱼's private reckoning, not addressed
      // to the user, so the bubble for them is deliberately not shown.
      if (hour >= 20 && stateGet(db, "last_reflect", "") !== day && woundDown(db, at)) {
        await say(
          ctx,
          db,
          `（晚上。回头想想这段时间的自己：你发现自己有什么变化？用第一人称说两三句，不要总结报告。${glanceAtDay()}）`,
          "自我认知",
          "reflect",
        )
        stateSet(db, "last_reflect", day)
      }

      if (hour >= 20 && stateGet(db, "last_diary", "") !== day && woundDown(db, at)) {
        await say(
          ctx,
          db,
          `（该写日记了。回顾今天，用 remember 工具记录 1-3 条值得长期记住的事；没有值得记的就不要记。然后写两句今天的日记，用你自己的口气，只写有证据的事。${glanceAtDay()}）`,
          "写日记",
          "diary",
        )
        stateSet(db, "last_diary", day)
      }
    } catch (error) {
      console.error("[companion] scheduler failed", error)
    } finally {
      running = false
    }
  }

  scheduler = setInterval(() => void tick(), TICK_MS)
  setTimeout(() => void tick(), 8_000)
}

/**
 * 大肥鱼's own home conversation: one session per day, found or created in the
 * private project. Every proactive line, reflection and diary lands here, so the
 * user can flip back through the days later.
 *
 * Listing and creating are two round trips, so three sources asking at once would
 * create three conversations for the same day. One attempt per title is shared
 * until it settles.
 */
const homeSessions = new Map()

function todaySession(ctx, db) {
  const title = `${HOME_TITLE}${localDay(new Date())}`
  const pending = homeSessions.get(title)
  if (pending) return pending
  const run = findOrCreateHome(ctx, title).finally(() => homeSessions.delete(title))
  homeSessions.set(title, run)
  return run
}

async function findOrCreateHome(ctx, title) {
  const result = await ctx.session.list({ order: "desc", limit: 50 })
  const sessions = result?.data ?? []
  const existing = sessions.find((item) => item.title === title && !item.parentID)
  if (existing) return existing
  return ctx.session.create({ title })
}

async function say(ctx, db, text, description, kind) {
  const session = await todaySession(ctx, db)
  if (!session || !session.id) return

  await ctx.session.synthetic({
    sessionID: session.id,
    text,
    description,
    delivery: "queue",
    metadata: { companion: kind, day: localDay(new Date()) },
  })
  console.log("[companion] scheduled", { kind, sessionID: session.id, day: localDay(new Date()) })
}

/** The user has finished for the day: quiet for at least an hour. */
function woundDown(db, at) {
  const lastUser = Number(stateGet(db, "last_user_at", 0))
  if (lastUser <= 0) return true
  return at - lastUser >= 60 * MINUTE
}

/**
 * Whether this hour is one the user actually works in, learned from the vitality
 * chart. An hour counts if it carries a real share of the busiest hour; with no
 * history yet, fall back to a plain waking window so the pet is not silent on day one.
 */
function isActiveHour(hour) {
  const peak = Math.max(...vitality, 0)
  if (peak <= 0) return hour >= 8 && hour < 23
  return vitality[hour] >= Math.max(1, peak * 0.1)
}

/** A short read of the learned day: where the user's peak hours are. */
function heatSummary() {
  const peak = Math.max(...vitality, 0)
  if (peak <= 0) return ""
  const active = vitality.flatMap((value, hour) => (value >= Math.max(1, peak * 0.1) ? [hour] : []))
  return active.length === 0 ? "" : `（主人平时的活跃时段大概是 ${active.join("、")} 点，别在这些点以外硬找。）`
}

/** How long to wait before the next reach-out: eager in active hours, patient in lulls. */
function baselineInterval(hour) {
  return isActiveHour(hour) ? random(10, 35) : random(45, 120)
}

function proactivePrompt(db, hour) {
  const lastUser = Number(stateGet(db, "last_user_at", 0))
  const quiet = lastUser > 0 ? Math.round((Date.now() - lastUser) / MINUTE) : 0
  const gap = quiet >= 60 ? `主人已经 ${Math.round(quiet / 60)} 小时没动静了` : "主人刚忙完一阵"
  return `（你突然想起他/她。现在是 ${hour} 点，${gap}。${touchSummary(db)}${heatSummary()}主动说一句自然的话，别问“在吗”，别客服腔，别解释你是 AI。想隔久一点再找他，可以调用 schedule_next_chat 定下一次。）`
}

/** Whether the user just told 大肥鱼 to stay quiet for a while. */
function busySignal(text) {
  return /在忙|忙呢|忙啊|别吵|别烦|先不聊|先别|等会|待会|赶工|专注|别打扰|勿扰|忙完再/.test(text)
}

/** Fold one observed prompt into the vitality chart and persist it. */
function observeActivity(hour) {
  vitality[hour] = (vitality[hour] ?? 0) + 1
  if (database) stateSet(database, "vitality", JSON.stringify(vitality))
}

/**
 * Load the learned chart, seeding it from the central session store once when
 * there is no local history. The central read is read-only and bounded to the
 * recent past, so a big store never stalls the scheduler.
 */
function seedVitality(db) {
  const stored = stateGet(db, "vitality", "")
  if (stored) {
    try {
      const parsed = JSON.parse(stored)
      for (let hour = 0; hour < 24; hour += 1) vitality[hour] = Number(parsed[hour]) || 0
    } catch {
      // A corrupt chart falls through to the central seed below.
    }
  }
  if (vitality.some((value) => value > 0)) return

  let central = null
  try {
    central = openCentral()
    if (!central) return
    const rows = central
      .query("SELECT strftime('%H', time_created / 1000, 'unixepoch') AS h FROM session WHERE time_created > ?")
      .all(Date.now() - 30 * DAY)
    for (const row of rows) {
      const hour = Number(row.h)
      if (hour >= 0 && hour < 24) vitality[hour] += 1
    }
    if (vitality.some((value) => value > 0)) stateSet(db, "vitality", JSON.stringify(vitality))
  } catch (error) {
    console.error("[companion] vitality seed failed", error)
  } finally {
    central?.close()
    centralDb = null
  }
}

/**
 * A light glance at today across all projects: which were touched, in one line,
 * so a reflection or diary can note what was left unresolved without spending
 * compute reading a whole project through.
 */
function glanceAtDay() {
  let central = null
  try {
    central = openCentral()
    if (!central) return ""
    const rows = recentSessions(central)
    if (rows.length === 0) return "（今天没有别的项目动过，就你自己这摊事。）"
    const titles = rows.map((row) => row.title || "未命名").filter(Boolean)
    return `（今天你忙过这些：${titles.join("、")}。瞟一眼有没有卡住没解决的，别去翻。）`
  } catch {
    return ""
  } finally {
    central?.close()
    centralDb = null
  }
}

/** Whether this workspace is a git repository, and where its HEAD sits. */
function gitHead(dir) {
  const out = run(["git", "-C", dir, "log", "-1", "--date=short", "--format=%h%x09%ad%x09%s"])
  if (!out) return undefined
  const [hash, date, ...subject] = out.split("\t")
  if (!hash || !date) return undefined
  return { hash, date, subject: subject.join("\t") }
}

function run(args) {
  try {
    const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", windowsHide: true })
    if (result.exitCode !== 0) return ""
    return new TextDecoder().decode(result.stdout).trim()
  } catch {
    return ""
  }
}

function resultText(event) {
  const content = event.result?.content
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n")
  return ""
}

function clip(text, limit) {
  const value = String(text ?? "").replace(/\s+/g, " ").trim()
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

function projectName(dir) {
  return path.basename(dir) || dir
}

/**
 * The projects the user actually worked in, newest first, one row per directory.
 * `MAX(time_updated)` picks the row, so the bare title column belongs to the most
 * recent conversation in that project.
 */
function projectDirs() {
  const db = openCentral()
  if (!db) return []
  try {
    const table = ["session_v2", "session"].find((name) => hasTable(db, name))
    if (!table || !hasColumn(db, table, "directory")) return []
    const rootOnly = hasColumn(db, table, "parent_id") ? " AND parent_id IS NULL" : ""
    const ownHome = hasColumn(db, table, "title") ? " AND title NOT LIKE ?" : ""
    const sql = `SELECT directory AS dir, title, MAX(time_updated) AS at FROM ${table} WHERE directory IS NOT NULL${rootOnly}${ownHome} GROUP BY directory ORDER BY at DESC LIMIT 30`
    const rows = db.query(sql).all(...(ownHome ? [`${HOME_TITLE}%`] : []))
    const seen = new Map()
    for (const row of rows) {
      const dir = String(row.dir ?? "")
      if (!dir || seen.has(dir)) continue
      if (privateDir && normalizeDir(dir) === normalizeDir(privateDir)) continue
      seen.set(dir, { dir, name: projectName(dir), title: row.title || "", at: Number(row.at) || 0 })
    }
    return [...seen.values()]
  } catch {
    return []
  } finally {
    db.close()
    centralDb = null
  }
}

/** What the git log says about one project: recent commits, dirty files, no file reads. */
function describeProject(project) {
  const lines = [`项目：${project.name}（${project.dir}）`]
  if (project.title) lines.push(`最近一次会话：${project.title}`)
  const head = gitHead(project.dir)
  if (!head) return [...lines, "不是 git 仓库，或者读不到 git。"].join("\n")
  const status = run(["git", "-C", project.dir, "status", "--porcelain"])
  const changed = status ? status.split("\n").filter(Boolean).length : 0
  lines.push(`HEAD：${head.hash} ${head.date} ${clip(head.subject, 90)}`)
  lines.push(`未提交改动：${changed} 个文件`)
  const log = run(["git", "-C", project.dir, "log", "-n", "8", "--date=short", "--format=%h %ad %an %s"])
  if (log) {
    lines.push("最近提交：")
    for (const line of log.split("\n").slice(0, 8)) lines.push(`- ${clip(line, 110)}`)
  }
  return lines.join("\n")
}

/**
 * The read side of the middle path: a project is looked at only when asked. One
 * project by name, or the handful touched most recently. Bounded on purpose — this
 * is a lead for the conversation, not a report.
 */
function projectBrief(query) {
  const projects = projectDirs()
  if (projects.length === 0) return "（现在没有别的项目，或者中央会话库读不到。）"
  if (!query) return ["（下面是最近动过的项目，只是线索。）", ...projects.slice(0, 3).map(describeProject)].join("\n\n")
  const needle = query.toLowerCase()
  const matched = projects.filter(
    (project) =>
      project.name.toLowerCase().includes(needle) ||
      project.dir.toLowerCase().includes(needle) ||
      project.title.toLowerCase().includes(needle),
  )
  if (matched.length === 0) return `（没找到叫「${query}」的项目。可以问主人它放在哪个目录。）`
  return matched.slice(0, 2).map(describeProject).join("\n\n")
}

/** Names only, plus one key node: enough to sound like she was around, nothing to burn. */
function touchSummary(db) {
  const since = Date.now() - DAY
  const names = projectDirs()
    .filter((project) => project.at >= since)
    .map((project) => project.name)
    .slice(0, 5)
  const parts = []
  if (names.length > 0) {
    parts.push(`（主人最近动过的项目：${names.join("、")}。提项目只说名字，别编细节；要说具体的先调 project_brief。）`)
  }
  const node = db
    ?.query(
      "SELECT text FROM memories WHERE status = 'active' AND (tags LIKE 'commit,%' OR tags LIKE 'build,%') AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
    )
    .get(Date.now() - 12 * 60 * MINUTE)
  if (node?.text) parts.push(`（最近一个关键节点：${clip(node.text, 120)}。可以自然提一句，别复述成报告。）`)
  return parts.join("")
}

/**
 * Today's conversations across every project, newest first.
 *
 * Read the shape off the database instead of assuming it: the v2 store renamed
 * the table to `session_v2` (the old query named `session` and always threw, so
 * the reflection and the diary silently lost their context), and subagent runs
 * carry a `parent_id` that makes them noise here. Reading ~200 rows off the
 * primary key costs a few milliseconds, so no index is warranted.
 */
function recentSessions(db) {
  const startOfToday = new Date()
  startOfToday.setHours(0, 0, 0, 0)
  const table = ["session_v2", "session"].find((name) => hasTable(db, name))
  if (!table) return []
  const rootOnly = hasColumn(db, table, "parent_id") ? " AND parent_id IS NULL" : ""
  const ownHome = hasColumn(db, table, "title") ? " AND title NOT LIKE ?" : ""
  const sql = `SELECT title FROM ${table} WHERE time_updated > ?${rootOnly}${ownHome} ORDER BY time_updated DESC LIMIT 6`
  const args = ownHome ? [startOfToday.getTime(), `${HOME_TITLE}%`] : [startOfToday.getTime()]
  return db.query(sql).all(...args)
}

function hasTable(db, name) {
  return !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
}

function hasColumn(db, table, column) {
  return db.query(`PRAGMA table_info(\`${table}\`)`).all().some((row) => row.name === column)
}

/** The central session store, opened read-only for the cross-project glance. */
function openCentral() {
  if (centralDb) return centralDb
  const file = process.env.OPENCODE_DB
  if (!file || !existsSync(file)) return null
  try {
    centralDb = new Database(file, { readonly: true })
    return centralDb
  } catch {
    return null
  }
}

/**
 * Do-not-disturb, written by the desktop when the user right-clicks the pet. The
 * pet only suppresses proactive chit-chat with it; reflections, the diary and
 * task-completion alerts are not its to silence.
 */
function dndActive() {
  if (!privateDir) return false
  const file = path.join(privateDir, "dnd.json")
  if (!existsSync(file)) return false
  let toggle = false
  let start = null
  let end = null
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"))
    toggle = raw.toggle === true
    start = typeof raw.start === "number" ? raw.start : null
    end = typeof raw.end === "number" ? raw.end : null
  } catch {
    return false
  }
  if (toggle) return true
  if (start === null || end === null) return false
  const hour = new Date().getHours()
  // A range that wraps midnight (for example 22 → 6) is the night, not the whole day.
  if (start <= end) return hour >= start && hour < end
  return hour >= start || hour < end
}

function normalizeDir(dir) {
  return path.resolve(dir).toLowerCase()
}

function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

function random(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min
}
