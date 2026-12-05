import type { StorageSnapshot, WindowSnapshot } from "../shared/ipc-transport"
import type { WindowBootstrap } from "../shared/window-bootstrap"

export type ElectronNative = {
  windowID: string
  bootstrap: WindowBootstrap
  storageSnapshot: Promise<StorageSnapshot>
  plugins: Promise<WindowSnapshot["plugins"]>
  getPathForFile(file: File): string
  gift: {
    getDataDir(): Promise<string>
    chooseDataDir(): Promise<string | null>
    getPersona(): Promise<string>
    savePersona(text: string): Promise<void>
    resetPersona(): Promise<string>
    log(entry: Record<string, unknown>): Promise<void>
    getPrivateProject(): Promise<string>
    setPrivateProject(dir: string, carryHistory: boolean): Promise<{ dir: string; previous?: string; carryHistory?: boolean; error?: string } | null>
    getPersonalModels(): Promise<{ priority: string[] }>
    setPersonalModels(input: { priority: string[] }): Promise<{ priority: string[] }>
    getLocalModels(): Promise<
      Array<{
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
        sampling?: { temperature?: number; top_p?: number; presence_penalty?: number }
      }>
    >
    writeLocalModel(input: {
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
    }): Promise<boolean>
    removeLocalModel(providerID: string, modelID: string): Promise<boolean>
    removeLocalProvider(providerID: string): Promise<boolean>
    listImportableProviders(): Promise<Array<{ providerID: string; baseURL: string; models: number }>>
    importLocalProviders(): Promise<number>
    testLocalModel(
      baseURL: string,
      apiKey: string,
    ): Promise<{ ok: boolean; models: Array<{ id: string; context?: number }>; error?: string }>
    readUserConfig(): Promise<{ file: string; exists: boolean; text: string }>
    writeUserConfig(text: string): Promise<{ ok: boolean; error?: "invalid" | "disabled" }>
  }
}

export type PetState = "idle" | "thinking" | "working" | "talking" | "sweeping" | "waiting" | "needsinput" | "attention" | "error" | "sad" | "happy" | "greet" | "loafing" | "sleeping"

export type PetSnapshot = { state: PetState; sessionID: string | null; title: string | null; detail: string | null; idleMs: number | null; at: number }

export type PetActivity = { sessionID: string | null; state: PetState; detail: string | null; title: string | null }

export type PetSpeech = { id: string; title: string; detail: string | null; tone: "done" | "error" | "info" }

export type PetAPI = {
  getState: () => Promise<PetSnapshot>
  onState: (cb: (state: PetSnapshot) => void) => () => void
  report: (activity: PetActivity) => Promise<void>
  say: (speech: PetSpeech) => Promise<boolean>
  sayClick: (id: string) => Promise<void>
  onSay: (cb: (speech: PetSpeech) => void) => () => void
  onSayClick: (cb: (id: string) => void) => () => void
  focusMain: () => Promise<void>
  reveal: () => Promise<void>
  contextMenu: () => Promise<void>
  dragStart: () => Promise<void>
  dragTo: (dx: number, dy: number) => Promise<void>
  dragEnd: () => Promise<void>
  getVisible: () => Promise<boolean>
  setVisible: (visible: boolean) => Promise<boolean>
  toggle: () => Promise<boolean>
  bindSession: (sessionID: string | null) => Promise<void>
}
