import { errorReason, lastReplyText, petSpeech, summarizeReply } from "@/runtime/server/pet-speech"
import { createEffect, createMemo, onCleanup, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { Schema } from "effect"
import type { SessionInfo } from "@opencode/client/promise"
import type { ServerSDK } from "@/runtime/server/client"
import type { Data } from "@opencode/client/solid"
import { usePlatform } from "@/runtime/platform/platform"
import { useLanguage } from "@/runtime/i18n/language"
import { useSettings } from "@/settings/model"
import { Persist, persisted, removePersisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"
import { playSoundById } from "@/shell/notifications/sound"
import type { createNotificationCoordinator } from "@/shell/notifications/coordinator"
import { ServerConnection } from "@/runtime/server/registry"
import { sessionIDHasOpenTab, useTabs } from "@/shell/tabs/tabs"
import { useServer } from "@/runtime/server/current"

type NotificationTabs = Pick<ReturnType<typeof useTabs>, "addSessionTab" | "rememberSessionRoute" | "select">

export function openNotificationSession(tabs: NotificationTabs, server: ServerConnection.Key, sessionID: string) {
  const tab = tabs.addSessionTab({ server, sessionId: sessionID })

  if (tab.type !== "session") return
  tabs.rememberSessionRoute(tab, sessionID)
  tabs.select(tab)
}

/** A session is unread when its latest terminal execution is newer than the last one any client viewed. */
function isSessionUnread(session?: Pick<SessionInfo, "time">) {
  const time = session?.time

  return time?.idle !== undefined && (time.viewed === undefined || time.idle > time.viewed)
}

/**
 * The companion tags the synthetic prompt that starts each of her turns with
 * `metadata.companion`: "proactive" for chit-chat, "reflect" and "diary" for her
 * private evening reckoning. Reading the last tag tells the notification which
 * of the three just finished, so chit-chat may pop the bubble while the other two
 * stay silent.
 */
function companionKind(messages: unknown): "proactive" | "greet" | "reflect" | "diary" | null {
  if (!Array.isArray(messages)) return null
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || typeof message !== "object") continue
    const metadata = (message as { metadata?: unknown }).metadata
    if (!metadata || typeof metadata !== "object") continue
    const kind = (metadata as { companion?: unknown }).companion
    if (kind === "proactive" || kind === "greet" || kind === "reflect" || kind === "diary") return kind
  }
  return null
}

// The list Desktop kept before unread state moved to the server. Until its viewed state reaches the server, unread
// state still honours it, so sessions read here don't light up while the server catches up.
const LegacyNotificationStore = Persistence.struct({
  list: Schema.optional(
    Persistence.array(Persistence.struct({ session: Schema.optional(Schema.String), viewed: Schema.Boolean })),
  ),
  // When this client first found the list. Sessions that went idle later are new, whatever the list says.
  started: Schema.optional(Schema.Finite),
})

// The carry-over waits this long after connecting so it doesn't compete with startup requests.
const LEGACY_MIGRATION_DELAY = 5_000

const LEGACY_MIGRATION_PAGE = 200

const LEGACY_MIGRATION_CONCURRENCY = 4

const VIEW_RETRY_DELAY = 250

const VIEW_RETRY_MAX_DELAY = 5_000

export function createServerNotificationState(input: {
  sdk: ServerSDK
  data: Data
  key: ServerConnection.Key
  coordinator: ReturnType<typeof createNotificationCoordinator>
}) {
  const platform = usePlatform()
  const settings = useSettings()
  const language = useLanguage()
  const tabs = useTabs()
  const disposed = { value: false }
  // Idle watermarks already reported per root session, so reactive re-runs don't re-post them.
  const acknowledged = new Map<string, number>()
  // A failed view report re-runs the tracking caller with backoff, like the TUI.
  const [state, setState] = createStore({ viewRetry: 0, legacyMigrated: false })
  let viewRetryTimer: ReturnType<typeof setTimeout> | undefined
  let viewRetryAttempt = 0
  onCleanup(() => clearTimeout(viewRetryTimer))

  const legacyTarget = Persist.serverGlobal(input.sdk.scope, "notification")
  const [legacy, setLegacy, , legacyReady] = persisted(legacyTarget, LegacyNotificationStore, {}, platform)
  const started = Date.now()
  const legacyStarted = () => legacy.started ?? started

  // Sessions the old list still had unread, while its viewed state hasn't reached the server yet.
  const legacyUnseen = createMemo(() => {
    const list = legacy.list

    if (!list || state.legacyMigrated) return

    return new Set(list.flatMap((item) => (!item.viewed && item.session ? [item.session] : [])))
  })

  // Idle watermarks the carry-over reported, so rows drawn from an older fetched copy of a session stay read.
  const legacyReported = new Map<string, number>()

  const unread = (session?: Pick<SessionInfo, "id" | "time">) => {
    const idle = session?.time.idle

    // Until the old list is read, a session it had read could flash unread.
    if (!legacyReady() || !session || idle === undefined || !isSessionUnread(session)) return false

    if (idle <= (legacyReported.get(session.id) ?? -Infinity)) return false
    const unseen = legacyUnseen()

    return !unseen || unseen.has(session.id) || idle > legacyStarted()
  }

  // Carry the old list's viewed state to the server in the background: page through every root session and report
  // the ones the server has unread but this client shows read. Then delete the list. A failure keeps it, and the
  // next connection retries; reports already made are skipped because the server then has them read.
  let legacyMigration: "idle" | "scheduled" | "running" = "idle"

  const migrateLegacy = async () => {
    legacyMigration = "running"
    let cursor: string | undefined

    for (;;) {
      const page = await input.sdk.api.session.list({
        limit: LEGACY_MIGRATION_PAGE,
        order: "desc",
        parentID: null,
        cursor,
      })

      const hidden = page.data.flatMap((session) =>
        session.time.idle !== undefined && isSessionUnread(session) && !unread(session)
          ? [{ sessionID: session.id, idle: session.time.idle }]
          : [],
      )

      for (let index = 0; index < hidden.length; index += LEGACY_MIGRATION_CONCURRENCY) {
        if (disposed.value) return

        await Promise.all(
          hidden.slice(index, index + LEGACY_MIGRATION_CONCURRENCY).map(async (report) => {
            await input.sdk.api.session.view(report)
            legacyReported.set(report.sessionID, report.idle)
          }),
        )
      }

      if (page.data.length === 0 || !page.cursor.next) break
      cursor = page.cursor.next
    }

    removePersisted(legacyTarget, platform)
    setState("legacyMigrated", true)
  }

  createEffect(() => {
    if (!legacyReady() || !legacyUnseen()) return

    if (untrack(() => legacy.started) === undefined) setLegacy("started", started)

    if (input.sdk.connection.status() !== "connected" || legacyMigration !== "idle") return
    legacyMigration = "scheduled"

    const timer = setTimeout(
      () =>
        void migrateLegacy().catch(() => {
          legacyMigration = "idle"
        }),
      LEGACY_MIGRATION_DELAY,
    )

    onCleanup(() => {
      clearTimeout(timer)

      if (legacyMigration === "scheduled") legacyMigration = "idle"
    })
  })

  const roots = (directory: string) =>
    input.data.session
      .list()
      .filter(
        (session) =>
          !session.parentID && session.time.archived === undefined && session.location.directory === directory,
      )

  const view = (sessionID: string) => {
    void state.viewRetry
    const root = input.data.session.root(sessionID)
    const session = input.data.session.get(root)
    const idle = session?.time.idle

    if (idle === undefined || !isSessionUnread(session) || acknowledged.get(root) === idle) return
    acknowledged.set(root, idle)
    void input.sdk.api.session.view({ sessionID: root, idle }).then(
      () => {
        clearTimeout(viewRetryTimer)
        viewRetryTimer = undefined
        viewRetryAttempt = 0
      },
      () => {
        if (acknowledged.get(root) !== idle) return
        acknowledged.delete(root)

        if (viewRetryTimer) return

        const delay = Math.min(VIEW_RETRY_DELAY * 2 ** viewRetryAttempt, VIEW_RETRY_MAX_DELAY)
        viewRetryAttempt++
        viewRetryTimer = setTimeout(() => {
          viewRetryTimer = undefined
          setState("viewRetry", (value) => value + 1)
        }, delay)
      },
    )
  }

  // Loading the session keeps a background completion visible in the server-derived unread state.
  const lookup = async (sessionID: string) => {
    const session = input.data.session.get(sessionID)

    if (session) return session

    return input.data.session
      .sync(sessionID)
      .then(() => input.data.session.get(sessionID))
      .catch(() => undefined)
  }

  const handleSessionIdle = (sessionID: string, eventID: string) => {
    void lookup(sessionID).then(async (session) => {
      if (disposed.value) return

      if (!session) return

      if (session.parentID) return

      // 大肥鱼's own home. Proactive chit-chat pops the bubble even when the user is
      // not looking at the session — reaching out is the whole point, so it speaks
      // even while the window has focus. Reflections and the diary are her private
      // evening reckoning and stay silent, no bubble.
      //
      // A session nobody has opened has no transcript here, and the kind of message can only be
      // read from it. Load it first: otherwise her reach-out looks like any other completion and
      // stays silent on the pet, and the diary would be announced like a finished task.
      if (input.data.session.message.list(sessionID).length === 0)
        await input.data.session.message.sync(sessionID).catch(() => undefined)

      if (disposed.value) return

      const messages = input.data.session.message.list(sessionID)
      const companion = companionKind(messages)
      if (companion) {
        if ((companion === "proactive" || companion === "greet") && settings.notifications.agent()) {
          const line = summarizeReply(lastReplyText(messages)) ?? language.t("notification.speech.doneUnknown")
          void input.coordinator.system(
            `${input.key}\0${eventID}`,
            () =>
              platform.notify(
                line,
                undefined,
                () => openNotificationSession(tabs, input.key, sessionID),
                "info",
                { always: true },
              ),
            { always: true },
          )
        }
        return
      }

      const hasOpenTab = sessionIDHasOpenTab(tabs.store, input.key, sessionID)

      if (hasOpenTab && settings.sounds.agentEnabled()) {
        void input.coordinator.sound(`${input.key}\0${eventID}`, () => playSoundById(settings.sounds.agent()))
      }

      if (hasOpenTab && settings.notifications.agent()) {
        // The pet reports back in its own words instead of labelling the event: the model's
        // closing line already says what got done, in this conversation's language and terms.
        const line = petSpeech({
          kind: "done",
          reply: lastReplyText(input.data.session.message.list(sessionID)),
          task: session.title,
          t: language.t,
        })
        void input.coordinator.system(`${input.key}\0${eventID}`, () =>
          platform.notify(line, undefined, () => openNotificationSession(tabs, input.key, sessionID), "done"),
        )
      }
    })
  }

  const handleSessionError = (sessionID: string, eventID: string, error: unknown) => {
    void lookup(sessionID).then((session) => {
      if (disposed.value) return

      if (session?.parentID) return

      const hasOpenTab = sessionIDHasOpenTab(tabs.store, input.key, sessionID)

      if (hasOpenTab && settings.sounds.errorsEnabled()) {
        void input.coordinator.sound(`${input.key}\0${eventID}`, () => playSoundById(settings.sounds.errors()))
      }

      const reason = errorReason(error, language.t("notification.session.error.fallbackDescription"))
      const line = petSpeech({ kind: "error", task: session?.title ?? null, detail: reason, t: language.t })

      if (hasOpenTab && settings.notifications.errors()) {
        void input.coordinator.system(`${input.key}\0${eventID}`, () =>
          platform.notify(line, undefined, () => openNotificationSession(tabs, input.key, sessionID), "error"),
        )
      }
    })
  }

  const unsub = input.sdk.event.listen((event) => {
    if (event.type === "session.execution.failed") {
      handleSessionError(event.data.sessionID, event.id, event.data.error)

      return
    }

    if (event.type === "session.execution.succeeded") handleSessionIdle(event.data.sessionID, event.id)
  })

  onCleanup(() => {
    disposed.value = true
    unsub()
  })

  return {
    session: {
      /**
       * Whether the session's root has an execution result no client has viewed yet. `snapshot` stands in for a root
       * session that isn't loaded, such as a row from the fetched home index.
       */
      unread(sessionID: string, snapshot?: SessionInfo) {
        return unread(input.data.session.get(input.data.session.root(sessionID)) ?? snapshot)
      },
      /** Reports the session's latest idle transition to the server as viewed. */
      markViewed: view,
    },
    project: {
      hasUnread(directory: string) {
        return roots(directory).some((session) => unread(session))
      },
      markViewed(directory: string) {
        roots(directory).forEach((session) => view(session.id))
      },
    },
  }
}

export const useNotification = () => {
  const server = useServer()

  return server.ctx.notification
}
