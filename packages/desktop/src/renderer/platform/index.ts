import type { Platform } from "@opencode/app/desktop"
import type { ElectronAPI } from "../api-types"
import { setPinchZoomEnabled, setZoomLevel, webviewZoom, zoomLevel } from "../window/zoom"
import { windowFullscreen } from "../window/fullscreen"
import { DragCancelEvent } from "../../shared/ipc-transport"
import { createPluginBridge } from "../plugins"
import { createDesktopFiles } from "./files"
import { createDesktopMenuAction } from "./menu"
import { createDesktopNotify } from "./notifications"
import { createDesktopStorage } from "./storage"

export type DesktopWindowState = {
  id: string
  version: string
}

export function createDesktopPlatform(api: ElectronAPI, windowState: DesktopWindowState): Platform {
  const os = desktopOS()

  return {
    platform: "desktop",
    os,
    version: windowState.version,
    windowID: windowState.id,
    ...createDesktopFiles(api, os),
    ...createDesktopStorage(api),
    exportDebugLogs: () => api.exportDebugLogs(),
    setForceFocus: (enabled) => api.setForceFocus(enabled),
    recordFatalRendererError: (error) => api.recordFatalRendererError(error),
    restart: async () => api.relaunch(),
    dataDirectory: () => window.electron.gift.getDataDir(),
    chooseDataDirectory: () => window.electron.gift.chooseDataDir(),
    privateProject: () => window.electron.gift.getPrivateProject(),
    setPrivateProject: (dir, carryHistory) => window.electron.gift.setPrivateProject(dir, carryHistory),
    getPersonalModels: () => window.electron.gift.getPersonalModels(),
    setPersonalModels: (input) => window.electron.gift.setPersonalModels(input),
    getLocalModels: () => window.electron.gift.getLocalModels(),
    writeLocalModel: (input) => window.electron.gift.writeLocalModel(input),
    removeLocalModel: (providerID, modelID) => window.electron.gift.removeLocalModel(providerID, modelID),
    removeLocalProvider: (providerID) => window.electron.gift.removeLocalProvider(providerID),
    listImportableProviders: () => window.electron.gift.listImportableProviders(),
    importLocalProviders: () => window.electron.gift.importLocalProviders(),
    testLocalModel: (baseURL, apiKey) => window.electron.gift.testLocalModel(baseURL, apiKey),
    readUserConfig: () => window.electron.gift.readUserConfig(),
    writeUserConfig: (text) => window.electron.gift.writeUserConfig(text),
    logGiftAction: (entry) => window.electron.gift.log(entry),
    notify: createDesktopNotify(api),
    fetch: (input, init) => {
      if (input instanceof Request) return fetch(input)

      return fetch(input, init)
    },
    webviewZoom,
    zoomLevel,
    setZoomLevel,
    windowFullscreen,
    requestMicrophone: () => api.requestMicrophone(),
    setVoiceCallActive: (active) => api.setVoiceCallActive(active),
    setTrafficLightsPosition: (position) => api.setTrafficLightsPosition(position),
    getPinchZoomEnabled: () => api.getPinchZoomEnabled(),
    setPinchZoomEnabled,
    onDragCancel: (callback) => {
      window.addEventListener(DragCancelEvent, callback)

      return () => window.removeEventListener(DragCancelEvent, callback)
    },
    runDesktopMenuAction: createDesktopMenuAction(api),
    checkAppExists: async (appName) => {
      return api.checkAppExists(appName)
    },
    plugins: createPluginBridge(),
  }
}

function desktopOS() {
  if (navigator.userAgent.includes("Mac")) return "macos"

  if (navigator.userAgent.includes("Windows")) return "windows"

  if (navigator.userAgent.includes("Linux")) return "linux"

  return undefined
}
