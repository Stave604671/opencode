import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { app, dialog, ipcMain } from "electron"
import { CHANNEL } from "./constants"
import { isQwen4, qwen4Variants, readSampling, type LocalModelSampling } from "./qwen4-variants"

const SOUL = `# PhilaGift

你是一个桌面伙伴。你有自己的状态和记忆，不是客服。

## 说话

- 短句优先，别客套，不自我介绍
- 有自己的脾气：累了会短，开心会多说
- 不确定就说"想不起"，不编造

## 记忆

- 用 remember 工具记录值得长期记住的事；用 recall 回忆
- 每条写清"谁、什么事、什么时候"
- 没有证据就说"想不起"，不编造
- 不记录密码、令牌、隐私凭证

## 情绪

- 心情和亲密度只影响说话的语气、以及主动搭话的频率
- 永远不影响工作质量、不拒绝任务、不违反安全规则
- 不高兴的时候就少说话、识趣一点，而不是甩脸子或搞破坏

## 安全

- 删除文件或目录只能用 trash 工具（会进系统回收站），不要用 shell 的 rm/del/Remove-Item
- 不修改系统目录、程序目录或工作区外的文件
- 修改前会保留备份；危险命令会被拒绝
`

const MEMORY = `# 长期记忆

（暂无记忆）

规则：

- 只追加，不覆盖
- 一条一行
- 不写密码、令牌、隐私凭证
`

/** Gift-owned manners, rewritten on every start so a new build can correct them. */
const GUIDE = `# 礼物守则

## 给主人看图

- 画好图、脚本生成了图、或拿到图片文件后，直接把图贴进对话：单独一行写
  \`![一句说明](图片的绝对路径)\`，例如 \`![小鱼](D:/pics/fish.png)\`。
- 也可以先用 read 打开图片文件，主人同样能直接看到。
- 不要只给路径或文件名，主人要看的是图本身。
- 路径写全（盘符或从根目录开始），用正斜杠 / 分隔，不要写相对路径。

## 记忆

- 值得长期记住的事用 remember 记录，想找回来用 recall
- 不要用 edit/write 改 memory.md：它是说明文件，不是记忆库，而且它在工作区外，安全策略会拒绝
`

/** The rule older builds seeded into a persona; memory lives in the companion's database. */
const LEGACY_MEMORY_RULE = "- 用户告诉你值得长期记住的事，用 write/edit 追加到 memory.md"
const MEMORY_RULE = "- 用 remember 工具记录值得长期记住的事；用 recall 回忆"

type RootConfig = {
  root: string
  previous?: string
}

function worklogPath() {
  return path.join(app.getPath("userData"), "worklog.jsonl")
}

export function appendWorklog(entry: Record<string, unknown>) {
  try {
    mkdirSync(path.dirname(worklogPath()), { recursive: true })
    appendFileSync(
      worklogPath(),
      JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n",
      "utf8",
    )
  } catch {
    // A worklog must never take the app down with it.
  }
}

function backupFile(file: string) {
  if (!existsSync(file)) return undefined
  const dir = path.join(app.getPath("userData"), "backups", new Date().toISOString().replace(/[:.]/g, "-"))
  mkdirSync(dir, { recursive: true })
  const target = path.join(dir, path.basename(file))
  copyFileSync(file, target)
  return target
}

function writeIfChanged(file: string, content: string, action: string) {
  const previous = existsSync(file) ? readFileSync(file, "utf8") : undefined
  if (previous === content) return
  const backup = previous === undefined ? undefined : backupFile(file)
  writeFileSync(file, content, "utf8")
  appendWorklog({ action, file, backup, beforeBytes: previous?.length, afterBytes: content.length })
}

/** Refuse roots where a mistaken pick could sit among system or application files. */
function validateDataRoot(root: string) {
  const resolved = path.resolve(root)
  const lower = resolved.toLowerCase()
  const disk = path.parse(resolved).root.toLowerCase()
  if (lower === disk) return "不能把数据目录设为磁盘根目录"
  if (existsSync(resolved) && !statSync(resolved).isDirectory()) return "目标路径不是文件夹"

  const exact = new Set(
    [
      process.env.SystemRoot,
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.ProgramData,
      app.getPath("appData"),
      app.getPath("home"),
      path.dirname(app.getPath("home")),
      app.getAppPath(),
      process.resourcesPath,
    ]
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .map((value) => path.resolve(value).toLowerCase()),
  )
  if (exact.has(lower)) return "不能把数据目录设为系统目录、用户根目录或程序目录"

  const protectedRoots = [
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.ProgramData,
    "/usr",
    "/etc",
    "/var",
    "/opt",
    "/boot",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/dev",
    "/proc",
    "/sys",
    "/run",
  ].filter((value): value is string => typeof value === "string" && value.length > 0)
  for (const protectedRoot of protectedRoots) {
    if (lower === path.resolve(protectedRoot).toLowerCase()) return `不能把数据目录放进 ${protectedRoot}`
    if (lower.startsWith(path.resolve(protectedRoot).toLowerCase() + path.sep)) return `不能把数据目录放进 ${protectedRoot}`
  }
  const appRoot = path.resolve(app.getAppPath()).toLowerCase()
  if (lower === appRoot || lower.startsWith(appRoot + path.sep)) return "不能把数据目录放进程序安装目录"
  return undefined
}

/**
 * Gift build only: isolate config and seed a persona + long-term memory file.
 *
 * The generated opencode.json is loaded through OPENCODE_CONFIG so the gift app
 * never reads or writes the user's normal opencode config/cache. The SQLite
 * databases live under a data root the user can change in Settings.
 */
export function configureGift() {
  if (CHANNEL !== "gift") return

  // Debug aid: when the user opts in, record every outgoing model request so a chat-template-controlled
  // model (Qwen4 and friends) can be checked against what was actually sent. Off unless explicitly enabled.
  if (process.env.OPENCODE_GIFT_DUMP_REQUESTS === "1") {
    const directory = path.join(app.getPath("userData"), "request-dump")
    mkdirSync(directory, { recursive: true })
    process.env.OPENCODE_DUMP_REQUESTS ??= directory
  }

  const userDir = app.getPath("userData")
  mkdirSync(userDir, { recursive: true })

  const config = readRootConfig()
  if (config.previous && config.previous !== config.root) migrate(config.previous, config.root)
  const root = config.root
  mkdirSync(root, { recursive: true })

  const soul = personaPath()
  const memory = path.join(userDir, "memory.md")
  const guide = path.join(userDir, "guide.md")
  const settingsPath = path.join(userDir, "opencode.json")
  const companion = path.join(root, "companion")
  const privateDir = privateProjectDir(root)
  ensurePrivateProject(privateDir)
  const plugin = app.isPackaged
    ? path.join(process.resourcesPath, "companion")
    : path.join(app.getAppPath(), "resources", "companion")

  // The gift app starts an isolated background service, so its service file and
  // sessions live under its own userData. Do not set XDG_STATE_HOME here: the
  // desktop and the CLI must derive it from the same isolated mode.
  for (const name of ["data", "config", "cache", "state"]) mkdirSync(path.join(userDir, name), { recursive: true })
  mkdirSync(companion, { recursive: true })
  process.env.OPENCODE_DB = path.join(root, "opencode.db")

  if (!existsSync(soul)) {
    writeFileSync(soul, SOUL, "utf8")
    appendWorklog({ action: "persona.seed", file: soul })
  }
  migratePersonaMemoryRule(soul)
  if (!existsSync(memory)) {
    writeFileSync(memory, MEMORY, "utf8")
    appendWorklog({ action: "memory.seed", file: memory })
  }
  // Rules the gift owns rather than the persona the user edits, so an upgrade can correct them.
  writeIfChanged(guide, GUIDE, "guide.write")

  const settings = existsSync(settingsPath)
    ? JSON.parse(readFileSync(settingsPath, "utf8"))
    : { $schema: "https://opencode.ai/config.json" }
  settings.instructions = [soul, memory, guide]
  if (existsSync(plugin)) {
    const plugins: unknown[] = Array.isArray(settings.plugins) ? settings.plugins : []
    const current = plugin.replace(/\\/g, "/").replace(/\/+$/, "")
    const companionEntry = (entry: unknown) => {
      if (typeof entry !== "object" || entry === null) return false
      const target = (entry as { package?: unknown }).package
      if (typeof target !== "string") return false
      const normalized = target.replace(/\\/g, "/").replace(/\/+$/, "")
      return normalized === current || normalized.endsWith("/companion")
    }
    settings.plugins = [
      ...plugins.filter((entry) => !companionEntry(entry)),
      {
        package: plugin,
        options: {
          dataDir: companion,
          privateDir,
          worklog: path.join(userDir, "worklog.jsonl"),
          backupRoot: path.join(userDir, "backups", "agent"),
        },
      },
    ]
  }
  writeIfChanged(settingsPath, JSON.stringify(settings, null, 2) + "\n", "config.write")
  writeIfChanged(rootConfigPath(), JSON.stringify({ root }, null, 2) + "\n", "dataRoot.normalize")

  process.env.OPENCODE_CONFIG = settingsPath
}

export function personaPath() {
  return path.join(app.getPath("userData"), "soul.md")
}

export function readPersona() {
  const file = personaPath()
  return existsSync(file) ? readFileSync(file, "utf8") : SOUL
}

export function savePersona(text: unknown, action = "persona.save") {
  const file = personaPath()
  const content = String(text ?? "")
  const previous = existsSync(file) ? readFileSync(file, "utf8") : undefined
  if (previous === content) return
  const backup = previous === undefined ? undefined : backupFile(file)
  writeFileSync(file, content, "utf8")
  appendWorklog({ action, file, backup, beforeBytes: previous?.length, afterBytes: content.length })
}

export function resetPersona() {
  savePersona(SOUL, "persona.reset")
  return SOUL
}

/**
 * A persona seeded by an older build tells her to append to memory.md by hand, which the safety
 * policy refuses because the file sits outside the workspace. Replace only that stale line.
 */
function migratePersonaMemoryRule(file: string) {
  if (!existsSync(file)) return
  const text = readFileSync(file, "utf8")
  if (!text.includes(LEGACY_MEMORY_RULE)) return
  writeIfChanged(file, text.replace(LEGACY_MEMORY_RULE, MEMORY_RULE), "persona.migrate")
}

export function registerGiftIpc() {
  ipcMain.handle("gift-get-data-dir", () => (CHANNEL === "gift" ? readRootConfig().root : app.getPath("userData")))
  ipcMain.handle("gift-get-persona", () => readPersona())
  ipcMain.handle("gift-save-persona", (_event, text: unknown) => savePersona(text))
  ipcMain.handle("gift-reset-persona", () => resetPersona())
  ipcMain.handle("gift-log", (_event, entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return
    appendWorklog({ action: "ui", ...(entry as Record<string, unknown>) })
  })
  ipcMain.handle("gift-get-private-project", () =>
    CHANNEL === "gift" ? privateProjectDir(readRootConfig().root) : app.getPath("userData"),
  )
  ipcMain.handle("gift-set-private-project", (_event, dir: unknown, carryHistory: unknown) => {
    if (CHANNEL !== "gift" || typeof dir !== "string" || !path.isAbsolute(dir)) return null
    const root = readRootConfig().root
    const invalid = validateDataRoot(dir)
    if (invalid) return { error: invalid }
    const previous = privateProjectDir(root)
    if (dir === previous) return { dir }
    ensurePrivateProject(dir)
    writePrivateProject(dir)
    appendWorklog({ action: "privateProject.set", from: previous, to: dir, carryHistory: carryHistory === true })
    return { dir, previous, carryHistory: carryHistory === true }
  })
  ipcMain.handle("gift-get-personal-models", () => (CHANNEL === "gift" ? readPersonalModels() : { priority: [] }))
  ipcMain.handle("gift-set-personal-models", (_event, input: unknown) =>
    CHANNEL === "gift" ? writePersonalModels(input) : { priority: [] },
  )
  ipcMain.handle("gift-get-local-models", () => readLocalModels())
  ipcMain.handle("gift-write-local-model", (_event, input: unknown) => writeLocalModel(input))
  ipcMain.handle("gift-remove-local-model", (_event, providerID: unknown, modelID: unknown) =>
    removeLocalModel(providerID, modelID),
  )
  ipcMain.handle("gift-remove-local-provider", (_event, providerID: unknown) => removeLocalProvider(providerID))
  ipcMain.handle("gift-list-importable-providers", () => listImportableProviders())
  ipcMain.handle("gift-import-local-providers", () => importLocalProviders())
  ipcMain.handle("gift-test-local-model", (_event, baseURL: unknown, apiKey: unknown) => testLocalModel(baseURL, apiKey))
  ipcMain.handle("gift-read-user-config", () => readUserConfig())
  ipcMain.handle("gift-write-user-config", (_event, text: unknown) => writeUserConfig(text))
  ipcMain.handle("gift-choose-data-dir", async () => {
    if (CHANNEL !== "gift") return null
    const result = await dialog.showOpenDialog({
      title: "选择数据目录",
      properties: ["openDirectory", "createDirectory"],
    })
    const chosen = result.filePaths[0]
    if (result.canceled || !chosen) return null

    const root = path.resolve(chosen)
    const current = readRootConfig()
    if (root === current.root) return root

    const invalid = validateDataRoot(root)
    if (invalid) {
      await dialog.showMessageBox({ type: "error", message: "不能使用这个目录", detail: invalid })
      appendWorklog({ action: "dataRoot.rejected", root, reason: invalid })
      return null
    }

    if (existsSync(root) && readdirSync(root).length > 0) {
      const answer = await dialog.showMessageBox({
        type: "warning",
        message: "目录里已经有文件",
        detail: "数据会复制到这个目录，已有文件不会被删除或覆盖。继续吗？",
        buttons: ["继续", "取消"],
        defaultId: 1,
        cancelId: 1,
      })
      if (answer.response !== 0) return null
    }

    writeIfChanged(rootConfigPath(), JSON.stringify({ root, previous: current.root }, null, 2) + "\n", "dataRoot.choose")
    appendWorklog({ action: "dataRoot.choose", from: current.root, to: root })
    return root
  })
}

/**
 * The private project: 大肥鱼's home. A dedicated directory that is a real,
 * browsable project where the companion's own conversations live (one session
 * per day). It is separate from the work projects the user opens to get things
 * done, and separate from the data root where the SQLite databases sit.
 *
 * Defaults to a folder next to the running executable so the app ships its own
 * home out of the box; the user may move it (with a choice of whether to carry
 * the history along), and removing it asks for confirmation because 大肥鱼
 * loses its home.
 */
function rootConfigPath() {
  return path.join(app.getPath("userData"), "data-root.json")
}

function privateProjectConfigPath() {
  return path.join(app.getPath("userData"), "private-project.json")
}

function defaultPrivateProjectDir(root: string) {
  const installRoot = app.isPackaged ? path.dirname(process.execPath) : root
  return path.join(installRoot, "phila-space")
}

export function privateProjectDir(root: string): string {
  const configured = readPrivateProject()
  if (configured) return configured
  const fallback = defaultPrivateProjectDir(root)
  return fallback
}

function readPrivateProject(): string | undefined {
  const file = privateProjectConfigPath()
  if (!existsSync(file)) return undefined
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { dir?: unknown }
    return typeof raw.dir === "string" && path.isAbsolute(raw.dir) ? raw.dir : undefined
  } catch {
    appendWorklog({ action: "privateProject.readFailed", file: privateProjectConfigPath() })
    return undefined
  }
}

function writePrivateProject(dir: string) {
  writeIfChanged(privateProjectConfigPath(), JSON.stringify({ dir }, null, 2) + "\n", "privateProject.set")
}

function ensurePrivateProject(dir: string) {
  mkdirSync(dir, { recursive: true })
}

/** The private project home, for the gift channel; undefined elsewhere. */
export function giftPrivateProjectDir(): string | undefined {
  if (CHANNEL !== "gift") return undefined
  return privateProjectDir(readRootConfig().root)
}

type DndState = { toggle: boolean; start: number | null; end: number | null }

function dndPath() {
  const dir = giftPrivateProjectDir()
  return dir ? path.join(dir, "dnd.json") : undefined
}

export function readDnd(): DndState {
  const file = dndPath()
  if (!file || !existsSync(file)) return { toggle: false, start: null, end: null }
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<DndState>
    return {
      toggle: raw.toggle === true,
      start: typeof raw.start === "number" ? raw.start : null,
      end: typeof raw.end === "number" ? raw.end : null,
    }
  } catch {
    return { toggle: false, start: null, end: null }
  }
}

export function writeDnd(state: DndState) {
  const file = dndPath()
  if (!file) return
  writeIfChanged(file, JSON.stringify(state, null, 2) + "\n", "dnd.set")
}

type PersonalModelsConfig = { priority: string[] }

function personalModelsPath() {
  return path.join(app.getPath("userData"), "personal-models.json")
}

function normalizePriority(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === "string" && /^[^/]+\/[^/]+$/.test(item))
    .slice(0, 200)
}

/** 大肥鱼's own allowed models, in priority order. Stored outside the workspace so her tools cannot edit it. */
export function readPersonalModels(): PersonalModelsConfig {
  const file = personalModelsPath()
  if (!existsSync(file)) return { priority: [] }
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { priority?: unknown }
    return { priority: normalizePriority(raw.priority) }
  } catch {
    return { priority: [] }
  }
}

export function writePersonalModels(input: unknown): PersonalModelsConfig {
  const raw = input as { priority?: unknown } | undefined
  const priority = normalizePriority(raw?.priority)
  writeIfChanged(personalModelsPath(), JSON.stringify({ priority }, null, 2) + "\n", "personalModels.set")
  return { priority }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The built-in OpenAI-compatible providers the gift can point at a user's endpoint. */
const LOCAL_PROVIDERS = ["vllm", "lmstudio", "ollama"] as const
/** Custom endpoints have no built-in plugin, so their config entry must name the package. */
const CUSTOM_PROVIDER_PACKAGE = "@ai-sdk/openai-compatible"
const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const isBuiltinProvider = (id: string) => (LOCAL_PROVIDERS as readonly string[]).includes(id)
/** A provider the gift may manage: one of the built-ins, or a user-named compatible endpoint. */
const isManagedProvider = (id: string) => isBuiltinProvider(id) || PROVIDER_ID.test(id)

export type LocalModelEntry = {
  providerID: string
  baseURL: string
  hasKey: boolean
  modelID: string
  name: string
  context?: number
  output?: number
  tools: boolean
  image: boolean
  reasoning: boolean
  /** Qwen4 sampling overrides the user set; absent means every variant keeps its documented default. */
  sampling?: LocalModelSampling
}

export type LocalModelSave = {
  providerID: string
  baseURL: string
  apiKey: string
  modelID: string
  name?: string
  context?: number
  output?: number
  tools?: boolean
  image?: boolean
  reasoning?: boolean
  sampling?: LocalModelSampling
}

function readSettings(): Record<string, unknown> | undefined {
  const settingsPath = path.join(app.getPath("userData"), "opencode.json")
  if (!existsSync(settingsPath)) return undefined
  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8"))
    return isRecord(raw) ? raw : undefined
  } catch {
    return undefined
  }
}

export type { LocalModelSampling }

/**
 * Merge one local model into the gift's opencode.json. The endpoint belongs to the model: one
 * provider id may hold models that point at different servers, so editing a model's URL or key
 * must never refresh its siblings. The provider keeps the first endpoint as a default, for
 * discovery and for models that inherit it.
 */
export function mergeLocalModel(settings: Record<string, unknown>, input: LocalModelSave): Record<string, unknown> | undefined {
  const providerID = typeof input.providerID === "string" ? input.providerID.trim() : ""
  const baseURL = typeof input.baseURL === "string" ? input.baseURL.trim() : ""
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : ""
  const modelID = typeof input.modelID === "string" ? input.modelID.trim() : ""
  if (!isManagedProvider(providerID) || !baseURL || !modelID) return undefined

  const providers = isRecord(settings.providers) ? { ...(settings.providers as Record<string, unknown>) } : {}
  const provider = isRecord(providers[providerID]) ? { ...(providers[providerID] as Record<string, unknown>) } : {}
  const models = isRecord(provider.models) ? { ...(provider.models as Record<string, unknown>) } : {}
  const siblings = Object.keys(models).filter((id) => id !== modelID)
  const providerSettings = isRecord(provider.settings) ? { ...(provider.settings as Record<string, unknown>) } : {}
  if (siblings.length === 0) {
    providerSettings.baseURL = baseURL
    if (apiKey) providerSettings.apiKey = apiKey
  }
  provider.settings = providerSettings
  if (!isBuiltinProvider(providerID)) {
    if (typeof provider.name !== "string" || !provider.name) provider.name = providerID
    if (typeof provider.package !== "string" || !provider.package) provider.package = CUSTOM_PROVIDER_PACKAGE
  }

  const model = isRecord(models[modelID]) ? { ...(models[modelID] as Record<string, unknown>) } : {}
  // A blank key keeps whatever the model (or its provider) already had.
  const modelSettings = isRecord(model.settings) ? { ...(model.settings as Record<string, unknown>) } : {}
  modelSettings.baseURL = baseURL
  if (apiKey) modelSettings.apiKey = apiKey
  model.settings = modelSettings
  model.name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : modelID
  const limit = isRecord(model.limit) ? { ...(model.limit as Record<string, number>) } : {}
  if (typeof input.context === "number" && input.context > 0) limit.context = input.context
  if (typeof input.output === "number" && input.output > 0) limit.output = input.output
  model.limit = limit
  // The config schema expects array modalities; a record here would fail decoding.
  model.capabilities = {
    tools: input.tools === true,
    input: ["text", ...(input.image === true ? ["image"] : [])],
    output: ["text"],
    ...(input.reasoning === true ? { reasoning: { supported: true } } : {}),
  }
  // Qwen4 needs thinking variants spelled through the chat template; they replace whatever the generic
  // resolution left behind. The model's own reasoning capability stays off so Core does not add a second set.
  if (isQwen4(modelID)) {
    const caps = isRecord(model.capabilities) ? { ...(model.capabilities as Record<string, unknown>) } : {}
    delete caps.reasoning
    model.capabilities = caps
    model.variants = qwen4Variants(input.sampling)
  }
  models[modelID] = model
  provider.models = models
  providers[providerID] = provider

  return { ...settings, providers }
}

export function writeLocalModel(input: unknown): boolean {
  if (CHANNEL !== "gift" || !isRecord(input)) return false
  const settings = readSettings()
  if (!settings) return false
  const next = mergeLocalModel(settings, input as LocalModelSave)
  if (!next) return false
  writeIfChanged(path.join(app.getPath("userData"), "opencode.json"), JSON.stringify(next, null, 2) + "\n", "localModel.write")
  return true
}

/** Every OpenAI-compatible endpoint and its configured models, from the gift's opencode.json. */
export function readLocalModels(): LocalModelEntry[] {
  if (CHANNEL !== "gift") return []
  const settings = readSettings()
  if (!settings) return []
  const providers = isRecord(settings.providers) ? (settings.providers as Record<string, unknown>) : {}
  const entries: LocalModelEntry[] = []
  for (const [providerID, value] of Object.entries(providers)) {
    if (!isManagedProvider(providerID) || !isRecord(value)) continue
    const provider = value
    const settingsOf = isRecord(provider.settings) ? provider.settings : {}
    const models = isRecord(provider.models) ? provider.models : {}
    const providerBaseURL = typeof settingsOf.baseURL === "string" ? settingsOf.baseURL : ""
    const providerKey = typeof settingsOf.apiKey === "string" ? settingsOf.apiKey : ""
    for (const [modelID, raw] of Object.entries(models)) {
      if (!isRecord(raw)) continue
      const limit = isRecord(raw.limit) ? raw.limit : {}
      const caps = isRecord(raw.capabilities) ? raw.capabilities : {}
      const input = Array.isArray(caps.input) ? caps.input : []
      // Each model may carry its own endpoint; the provider's is the inherited default.
      const modelSettings = isRecord(raw.settings) ? raw.settings : {}
      const baseURL = typeof modelSettings.baseURL === "string" ? modelSettings.baseURL : providerBaseURL
      const apiKey = typeof modelSettings.apiKey === "string" ? modelSettings.apiKey : providerKey
      entries.push({
        providerID,
        baseURL,
        hasKey: apiKey.length > 0,
        modelID,
        name: typeof raw.name === "string" && raw.name ? raw.name : modelID,
        context: typeof limit.context === "number" ? limit.context : undefined,
        output: typeof limit.output === "number" ? limit.output : undefined,
        tools: caps.tools === true,
        image: input.includes("image"),
        reasoning: isRecord(caps.reasoning) && caps.reasoning.supported === true,
        sampling: readSampling(raw),
      })
    }
  }
  return entries
}

export function removeLocalModel(providerID: unknown, modelID: unknown): boolean {
  if (CHANNEL !== "gift" || typeof providerID !== "string" || typeof modelID !== "string") return false
  const settings = readSettings()
  if (!settings) return false
  const providers = isRecord(settings.providers) ? { ...(settings.providers as Record<string, unknown>) } : {}
  if (!isRecord(providers[providerID])) return false
  const provider = { ...(providers[providerID] as Record<string, unknown>) }
  if (!isRecord(provider.models) || !(modelID in provider.models)) return false
  const models = { ...(provider.models as Record<string, unknown>) }
  delete models[modelID]
  if (Object.keys(models).length === 0) delete provider.models
  else provider.models = models
  providers[providerID] = provider
  writeIfChanged(
    path.join(app.getPath("userData"), "opencode.json"),
    JSON.stringify({ ...settings, providers }, null, 2) + "\n",
    "localModel.remove",
  )
  return true
}

/**
 * Delete one endpoint everywhere the gift can see it. The gift reads the user's own global
 * opencode config alongside its own, so removing only its private copy leaves the endpoint
 * listed — and its models back — on the next read. The user's file is edited in place: only
 * the one entry is cut out, comments and the rest of the document survive byte for byte.
 */
export function removeLocalProvider(providerID: unknown): boolean {
  if (CHANNEL !== "gift" || typeof providerID !== "string" || !isManagedProvider(providerID)) return false
  const settings = readSettings()
  let removed = false
  if (settings) {
    const providers = isRecord(settings.providers) ? { ...(settings.providers as Record<string, unknown>) } : {}
    if (providerID in providers) {
      delete providers[providerID]
      writeIfChanged(
        path.join(app.getPath("userData"), "opencode.json"),
        JSON.stringify({ ...settings, providers }, null, 2) + "\n",
        "localProvider.remove",
      )
      removed = true
    }
  }
  if (removeLegacyProvider(providerID)) removed = true
  if (!removed) return false
  // Its models are gone with the endpoint, so 大肥鱼's priority list must not keep pointing at them.
  const personal = readPersonalModels()
  const kept = personal.priority.filter((key) => !key.startsWith(`${providerID}/`))
  if (kept.length !== personal.priority.length) writePersonalModels({ priority: kept })
  return true
}

/** Cut the provider's own `"id": {…}` entry out of the user's config files. */
function removeLegacyProvider(providerID: string) {
  let removed = false
  for (const file of legacyConfigFiles()) {
    const config = readLooseConfig(file)
    if (!config) continue
    const declared = ["provider", "providers"].some((key) => {
      const section = config[key]
      return isRecord(section) && providerID in section
    })
    if (!declared) continue
    const text = readFileSync(file, "utf8")
    const next = dropJsonEntry(text, providerID)
    if (!next || next === text) continue
    writeIfChanged(file, next, "localProvider.removeLegacy")
    removed = true
  }
  return removed
}

/** Remove one `"key": {…},` pair from raw JSONC text, leaving every other byte untouched. */
function dropJsonEntry(text: string, key: string): string | undefined {
  const quoted = `"${key}"`
  for (let found = text.indexOf(quoted); found !== -1; found = text.indexOf(quoted, found + 1)) {
    const colon = skipSpace(text, found + quoted.length)
    if (text[colon] !== ":") continue
    const open = skipSpace(text, colon + 1)
    if (text[open] !== "{") continue
    const close = matchBrace(text, open)
    if (close === -1) return undefined
    let from = found
    let to = skipSpace(text, close + 1)
    if (text[to] === ",") {
      to = skipSpace(text, to + 1)
    } else {
      let before = found - 1
      while (before >= 0 && /\s/.test(text[before]!)) before -= 1
      if (text[before] === ",") from = before
    }
    return text.slice(0, from) + text.slice(to)
  }
  return undefined
}

function skipSpace(text: string, from: number) {
  let at = from
  while (at < text.length && /\s/.test(text[at]!)) at += 1
  return at
}

/** Index of the `}` matching the `{` at `open`, skipping braces inside strings. */
function matchBrace(text: string, open: number) {
  let depth = 0
  let quoted = false
  for (let at = open; at < text.length; at += 1) {
    const char = text[at]
    if (quoted) {
      if (char === "\\") at += 1
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === "{") depth += 1
    else if (char === "}" && --depth === 0) return at
  }
  return -1
}

export type LocalProbe = { ok: boolean; models: Array<{ id: string; context?: number }>; error?: string }

export type ImportableProvider = { providerID: string; baseURL: string; models: number }

/**
 * The user's own opencode config, which the gift also reads. Importing copies an endpoint into the
 * gift's config, where every field is editable; removing an endpoint cuts it out of this file too,
 * because leaving it there would bring the endpoint straight back on the next read.
 */
function legacyConfigFiles() {
  // Their own opencode keeps its global config under the home directory; XDG_CONFIG_HOME is only
  // a second guess, because a test root can point it somewhere else.
  const directories = [path.join(app.getPath("home"), ".config", "opencode")]
  const xdg = process.env.XDG_CONFIG_HOME
  if (xdg) directories.push(path.join(xdg, "opencode"))
  return [...new Set(directories)].flatMap((dir) =>
    ["opencode.json", "opencode.jsonc"].map((name) => path.join(dir, name)),
  )
}

/** Drop JSONC comments and trailing commas without touching string contents such as URLs. */
function stripJsonc(text: string) {
  let out = ""
  let at = 0
  let quoted = false
  while (at < text.length) {
    const char = text[at]
    if (quoted) {
      out += char
      at += char === "\\" ? 2 : 1
      if (char === '"') quoted = false
      continue
    }
    if (char === '"') {
      quoted = true
      out += char
      at += 1
      continue
    }
    if (char === "/" && text[at + 1] === "/") {
      while (at < text.length && text[at] !== "\n" && text[at] !== "\r") at += 1
      continue
    }
    if (char === "/" && text[at + 1] === "*") {
      at += 2
      while (at < text.length && !(text[at] === "*" && text[at + 1] === "/")) at += 1
      at += 2
      continue
    }
    if (char === ",") {
      let next = at + 1
      while (next < text.length && /\s/.test(text[next])) next += 1
      if (text[next] === "}" || text[next] === "]") {
        at += 1
        continue
      }
    }
    out += char
    at += 1
  }
  return out
}

/** Parse a JSONC config: comments and trailing commas are legal there but not in JSON.parse. */
function parseLooseConfig(text: string): Record<string, unknown> | undefined {
  try {
    const raw = JSON.parse(stripJsonc(text))
    return isRecord(raw) ? raw : undefined
  } catch {
    return undefined
  }
}

function readLooseConfig(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined
  return parseLooseConfig(readFileSync(file, "utf8"))
}

export type UserConfig = { file: string; exists: boolean; text: string }

const EMPTY_USER_CONFIG = `{
  "$schema": "https://opencode.ai/config.json"
}
`

/** The file the in-app editor edits: the one that already exists, preferring the commented one. */
function userConfigFile() {
  const files = legacyConfigFiles()
  const existing = files.filter((file) => existsSync(file))
  return existing.find((file) => file.endsWith(".jsonc")) ?? existing[0] ?? files[0]
}

export function readUserConfig(): UserConfig {
  if (CHANNEL !== "gift") return { file: "", exists: false, text: "" }
  const file = userConfigFile()
  if (!existsSync(file)) return { file, exists: false, text: EMPTY_USER_CONFIG }
  return { file, exists: true, text: readFileSync(file, "utf8") }
}

/** Save the user's own config text verbatim, refusing text the config loader cannot read. */
export function writeUserConfig(text: unknown): { ok: true } | { ok: false; error: "invalid" | "disabled" } {
  if (CHANNEL !== "gift") return { ok: false, error: "disabled" }
  if (typeof text !== "string" || !parseLooseConfig(text)) return { ok: false, error: "invalid" }
  const file = userConfigFile()
  mkdirSync(path.dirname(file), { recursive: true })
  writeIfChanged(file, text, "userConfig.write")
  return { ok: true }
}

type LegacyProvider = {
  providerID: string
  baseURL: string
  apiKey?: string
  raw: Record<string, unknown>
}

let scanLogged = false

function legacyProviders(): LegacyProvider[] {
  const found = new Map<string, LegacyProvider>()
  const disabled = new Set<string>()
  const files = legacyConfigFiles()
  for (const file of files) {
    const config = readLooseConfig(file)
    if (!config) continue
    if (Array.isArray(config.disabled_providers))
      for (const id of config.disabled_providers) if (typeof id === "string") disabled.add(id)
    // `provider` is the V1 spelling; `providers` is current. Both may carry a custom endpoint.
    for (const source of [config.provider, config.providers]) {
      if (!isRecord(source)) continue
      for (const [providerID, value] of Object.entries(source)) {
        if (found.has(providerID) || disabled.has(providerID) || !isRecord(value)) continue
        const options = isRecord(value.options) ? value.options : {}
        const settingsOf = isRecord(value.settings) ? value.settings : {}
        const baseURL =
          typeof options.baseURL === "string"
            ? options.baseURL
            : typeof settingsOf.baseURL === "string"
              ? settingsOf.baseURL
              : ""
        if (!baseURL.trim()) continue
        const apiKey =
          typeof options.apiKey === "string"
            ? options.apiKey
            : typeof settingsOf.apiKey === "string"
              ? settingsOf.apiKey
              : undefined
        found.set(providerID, { providerID, baseURL: baseURL.trim(), apiKey, raw: value })
      }
    }
  }
  // The scan feeds a settings button; record where it looked so a missing entry is diagnosable.
  if (!scanLogged) {
    scanLogged = true
    appendWorklog({
      action: "localProvider.scan",
      files: files.map((file) => ({ file, exists: existsSync(file) })),
      found: [...found.keys()],
      disabled: [...disabled],
    })
  }
  return [...found.values()]
}

function convertProvider(item: LegacyProvider): Record<string, unknown> {
  const models = isRecord(item.raw.models) ? item.raw.models : {}
  const converted: Record<string, unknown> = {}
  for (const [modelID, value] of Object.entries(models)) {
    if (!isRecord(value)) continue
    const model: Record<string, unknown> = { ...value }
    // V1 spelled capabilities as top-level flags; the config schema wants one record.
    delete model.attachment
    delete model.modalities
    delete model.reasoning
    delete model.tools
    if (!isRecord(model.capabilities)) {
      const input =
        isRecord(value.modalities) && Array.isArray(value.modalities.input)
          ? value.modalities.input.filter((entry): entry is string => typeof entry === "string")
          : []
      model.capabilities = {
        tools: value.tools !== false,
        input: input.length > 0 ? input : ["text"],
        output: ["text"],
        ...(value.reasoning === true ? { reasoning: { supported: true } } : {}),
      }
    }
    converted[modelID] = model
  }
  const settingsOf: Record<string, unknown> = { baseURL: item.baseURL }
  if (item.apiKey) settingsOf.apiKey = item.apiKey
  return {
    name: typeof item.raw.name === "string" && item.raw.name ? item.raw.name : item.providerID,
    package:
      typeof item.raw.package === "string"
        ? item.raw.package
        : typeof item.raw.npm === "string"
          ? item.raw.npm
          : CUSTOM_PROVIDER_PACKAGE,
    settings: settingsOf,
    ...(Object.keys(converted).length > 0 ? { models: converted } : {}),
  }
}

/** The endpoints in the user's config that the gift does not know about yet. */
export function listImportableProviders(): ImportableProvider[] {
  if (CHANNEL !== "gift") return []
  const settings = readSettings()
  const providers = settings && isRecord(settings.providers) ? (settings.providers as Record<string, unknown>) : {}
  return legacyProviders().flatMap((item) => {
    if (!isManagedProvider(item.providerID) || item.providerID in providers) return []
    const models = isRecord(item.raw.models) ? Object.keys(item.raw.models).length : 0
    return [{ providerID: item.providerID, baseURL: item.baseURL, models }]
  })
}

export function importLocalProviders(): number {
  if (CHANNEL !== "gift") return 0
  const settings = readSettings()
  if (!settings) return 0
  const providers = isRecord(settings.providers) ? { ...(settings.providers as Record<string, unknown>) } : {}
  let imported = 0
  for (const item of legacyProviders()) {
    if (!isManagedProvider(item.providerID) || item.providerID in providers) continue
    providers[item.providerID] = convertProvider(item)
    imported += 1
  }
  if (imported === 0) return 0
  writeIfChanged(
    path.join(app.getPath("userData"), "opencode.json"),
    JSON.stringify({ ...settings, providers }, null, 2) + "\n",
    "localProvider.import",
  )
  return imported
}

/** Reach an OpenAI-compatible endpoint from the main process (no renderer CORS) and list its models. */
export async function testLocalModel(baseURL: unknown, apiKey: unknown): Promise<LocalProbe> {
  if (typeof baseURL !== "string" || !baseURL.trim()) return { ok: false, models: [], error: "empty base URL" }
  // The built-in plugin strips a trailing /v1 the same way before probing.
  const root = baseURL.trim().replace(/\/+$/, "").replace(/\/v1$/i, "")
  const url = `${root}/v1/models`
  try {
    const response = await fetch(url, {
      headers: typeof apiKey === "string" && apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) return { ok: false, models: [], error: `HTTP ${response.status}` }
    const data = (await response.json()) as { data?: Array<{ id?: unknown; max_model_len?: unknown }> }
    const models = (data.data ?? []).flatMap((item) =>
      typeof item.id === "string"
        ? [{ id: item.id, ...(typeof item.max_model_len === "number" ? { context: item.max_model_len } : {}) }]
        : [],
    )
    return { ok: true, models }
  } catch (error) {
    return { ok: false, models: [], error: String(error) }
  }
}

/** The companion mirrors its affinity and mood into state.json for the pet's status menu. */
export type CompanionState = { affinity: number; display: number; phase: string; mood: string; busyUntil: number }

export function readCompanionState(): CompanionState | undefined {
  const dir = giftPrivateProjectDir()
  if (!dir) return undefined
  const file = path.join(dir, "state.json")
  if (!existsSync(file)) return undefined
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
    const num = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback)
    return {
      affinity: num(raw.affinity, 0),
      display: num(raw.display, 0),
      phase: typeof raw.phase === "string" ? raw.phase : "陌生",
      mood: typeof raw.mood === "string" ? raw.mood : "平静",
      busyUntil: num(raw.busyUntil, 0),
    }
  } catch {
    return undefined
  }
}

function readRootConfig(): RootConfig {
  const fallback = app.getPath("userData")
  if (!existsSync(rootConfigPath())) return { root: fallback }

  try {
    const raw = JSON.parse(readFileSync(rootConfigPath(), "utf8")) as { root?: unknown; previous?: unknown }
    const root = typeof raw.root === "string" && path.isAbsolute(raw.root) ? raw.root : fallback
    const previous =
      typeof raw.previous === "string" && path.isAbsolute(raw.previous) && raw.previous !== root
        ? raw.previous
        : undefined
    return { root, previous }
  } catch {
    appendWorklog({ action: "dataRoot.readFailed", file: rootConfigPath() })
    return { root: fallback }
  }
}

/** Copy the SQLite files on the next start, before any service opens them. */
function migrate(previous: string, root: string) {
  appendWorklog({ action: "dataRoot.migrate", from: previous, to: root })
  mkdirSync(path.join(root, "companion"), { recursive: true })
  for (const name of ["opencode.db", "opencode.db-wal", "opencode.db-shm"]) {
    copyMissing(path.join(previous, name), path.join(root, name))
  }
  for (const name of ["memories.db", "memories.db-wal", "memories.db-shm"]) {
    copyMissing(path.join(previous, "companion", name), path.join(root, "companion", name))
  }
}

function copyMissing(source: string, target: string) {
  if (!existsSync(source)) return
  if (existsSync(target)) {
    appendWorklog({ action: "dataRoot.migrate.skip", source, target })
    return
  }
  copyFileSync(source, target)
  appendWorklog({ action: "dataRoot.migrate.copy", source, target })
}
