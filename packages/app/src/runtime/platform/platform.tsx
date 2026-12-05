import { createSimpleContext } from "@opencode/ui/context"
import type { AsyncStorage, SyncStorage } from "@solid-primitives/storage"
import type { Accessor } from "solid-js"
import type { DesktopMenuAction, DesktopZoomLevel } from "@/shell/commands/desktop-menu"
import type { DraftStore } from "@/runtime/persistence/drafts"
import type { Bridge } from "@opencode/plugin/gui/host"

type PickerPaths = string | string[] | null

type OpenDirectoryPickerOptions = { title?: string; multiple?: boolean }

type OpenAttachmentPickerOptions = {
  title?: string
  multiple?: boolean
  accept?: string[]
  extensions?: string[]
  defaultPath?: string
}

type OpenFilePathPickerOptions = { title?: string; multiple?: boolean; extensions?: string[] }

type SaveFilePickerOptions = { title?: string; defaultPath?: string }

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
  /** Qwen4 sampling overrides; absent means the documented per-mode defaults apply. */
  sampling?: { temperature?: number; top_p?: number; presence_penalty?: number }
}

export type LocalModelInput = {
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
  sampling?: { temperature?: number; top_p?: number; presence_penalty?: number }
}

export type LocalProbeModel = { id: string; context?: number }

type PlatformName = "web" | "desktop"

type DesktopOS = "macos" | "windows" | "linux"

export type FatalRendererErrorLog = {
  error: string
  url: string
  version?: string
  platform: PlatformName
  os?: DesktopOS
}

type PlatformBase = {
  requestMicrophone?(): Promise<boolean>
  setVoiceCallActive?(active: boolean): Promise<void>
  /** App version */
  version?: string

  /** Open a web or mail URL in the default system application */
  openExternal(url: string): void

  /** Open an authentication page, reporting whether the browser could be launched. */
  openBrowser?(url: string): Promise<boolean>

  /** Open a local path in a local app (desktop only) */
  openPath?(path: string, app?: string): Promise<void>

  /** Open a local file URL in its default app (desktop only) */
  openLocalFile?(url: string): void

  /** Reveal a local path in the system file manager; false when the path does not exist (desktop only) */
  revealPath?(path: string): Promise<boolean>

  /** Restart the app  */
  restart(): Promise<void>

  /** Directory holding the gift app's SQLite data */
  dataDirectory?(): Promise<string>

  /** Ask the native picker for a new data directory; null when cancelled. Applies after restart. */
  chooseDataDirectory?(): Promise<string | null>

  /** The private project 大肥鱼 calls home: her own personal conversation, separate from work projects. */
  privateProject?(): Promise<string>

  /** Move the private project home; `carryHistory` carries her conversations along. */
  setPrivateProject?(dir: string, carryHistory: boolean): Promise<{ dir: string; error?: string } | null>

  /** 大肥鱼's allowed models in priority order (keys `provider/model`); empty means no restriction. */
  getPersonalModels?(): Promise<{ priority: string[] }>
  setPersonalModels?(input: { priority: string[] }): Promise<{ priority: string[] }>

  /** Local / OpenAI-compatible providers and models from the gift's config. */
  getLocalModels?(): Promise<LocalModelEntry[]>
  writeLocalModel?(input: LocalModelInput): Promise<boolean>
  removeLocalModel?(providerID: string, modelID: string): Promise<boolean>
  removeLocalProvider?(providerID: string): Promise<boolean>
  /** Endpoints declared in the user's own opencode config, which removal edits in place. */
  listImportableProviders?(): Promise<Array<{ providerID: string; baseURL: string; models: number }>>
  importLocalProviders?(): Promise<number>
  testLocalModel?(baseURL: string, apiKey: string): Promise<{ ok: boolean; models: LocalProbeModel[]; error?: string }>

  /** The user's own opencode config, which the gift reads alongside its private one. */
  readUserConfig?(): Promise<{ file: string; exists: boolean; text: string }>
  /** Save that config text verbatim; the main process refuses text it cannot parse. */
  writeUserConfig?(text: string): Promise<{ ok: boolean; error?: "invalid" | "disabled" }>

  /** Append a user-driven settings change to the desktop gift worklog. */
  logGiftAction?(entry: Record<string, unknown>): Promise<void> | void

  /**
   * Send a system notification; `tone` lets a platform draw it in the pet's voice.
   * `always` asks for delivery even while the window has focus, for a reach-out the
   * pet should still say out loud; platforms without a pet ignore it.
   */
  notify(
    title: string,
    description?: string,
    onClick?: () => void,
    tone?: "done" | "error" | "info",
    options?: { always?: boolean },
  ): Promise<void>

  /** Open a native attachment picker and read selected files sequentially (desktop only) */
  openAttachmentPickerDialog?<Value>(
    opts: OpenAttachmentPickerOptions,
    onFile: (file: File) => Promise<Value>,
  ): Promise<void>

  /** Open a native file picker and return the selected paths without reading the files (desktop only) */
  openFilePathPickerDialog?(opts: OpenFilePathPickerOptions): Promise<string[] | null>

  /** Resolve the native source path for a desktop File. */
  getPathForFile?(file: File): string

  /** Observe native drag cancellation that does not reach the renderer event loop. */
  onDragCancel?(callback: () => void): () => void

  /** Open a native save file dialog and write content to the selected path (desktop only) */
  saveFile?(opts: SaveFilePickerOptions, content: string): Promise<boolean>

  /** Storage mechanism, defaults to localStorage */
  storage?: (name?: string) => SyncStorage | AsyncStorage

  /** Prompt drafts, history, and their blobs. */
  draftStore?: DraftStore

  /** Fetch override */
  fetch?: typeof fetch

  /** Webview zoom level (desktop only) */
  webviewZoom?: Accessor<number>

  /** Saved interface zoom level; a pinch can move `webviewZoom` off it (desktop only) */
  zoomLevel?: Accessor<DesktopZoomLevel>

  /** Save an interface zoom level and apply it to every window (desktop only) */
  setZoomLevel?(level: DesktopZoomLevel): Promise<void>

  /** Whether the native desktop window is fullscreen */
  windowFullscreen?: Accessor<boolean>

  /** Move the native macOS traffic lights' top-left corner, in window points (desktop only) */
  setTrafficLightsPosition?(position: { x: number; y: number }): Promise<void>

  /** Get whether native pinch/Ctrl-scroll zoom gestures are enabled (desktop only) */
  getPinchZoomEnabled?(): Promise<boolean> | boolean

  /** Allow native pinch/Ctrl-scroll zoom gestures (desktop only) */
  setPinchZoomEnabled?(enabled: boolean): Promise<void> | void

  /** Run a desktop-only menu action from the app chrome */
  runDesktopMenuAction?(action: DesktopMenuAction): Promise<void> | void

  /** Check if an editor app exists (desktop only) */
  checkAppExists?(appName: string): Promise<boolean>

  /** Read image from clipboard (desktop only) */
  readClipboardImage?(): Promise<File | null>

  /** Write text to the native clipboard (desktop only) */
  writeClipboardText?(text: string): Promise<void>

  /** Export collected diagnostic logs (desktop only) */
  exportDebugLogs?(): Promise<string>

  /** Force focus styles on interactive elements through desktop devtools (desktop only) */
  setForceFocus?(enabled: boolean): Promise<void>

  /** Record a fatal renderer error in platform logs (desktop only) */
  recordFatalRendererError?(error: FatalRendererErrorLog): Promise<void>

  /** GUI plugin bridge to the main-process plugin host (desktop only). */
  plugins?: Bridge
}

export type Platform = PlatformBase &
  (
    | { platform: "web"; os?: never; windowID?: never }
    | {
        platform: "desktop"
        os?: DesktopOS
        /** Stable platform window identity for window-scoped persistence */
        windowID: string
        openDirectoryPickerDialog(opts?: OpenDirectoryPickerOptions): Promise<PickerPaths>
      }
  )

export const { use: usePlatform, provider: PlatformProvider } = createSimpleContext({
  name: "Platform",
  init: (props: { value: Platform }) => {
    return props.value
  },
})
