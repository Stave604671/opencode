import { createEffect, createMemo, createResource, createSignal, Show } from "solid-js"
import type { SessionInfo } from "@opencode/client/promise"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { ServerConnection } from "@/runtime/server/registry"
import type { HomeController } from "./model"

/**
 * 大肥鱼's home: a personal conversation set apart from the work projects. It
 * is one session per day, and it doubles as the boot that wakes the companion —
 * the private project's location is only alive once a session exists in it, so
 * ensuring today's session here is what starts the pet's own clock.
 */

const pad = (value: number) => String(value).padStart(2, "0")
const dayOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const titleOf = (day: string) => `大肥鱼 · ${day}`
const shiftDay = (day: string, delta: number) => {
  const date = new Date(`${day}T12:00:00`)
  date.setDate(date.getDate() + delta)
  return dayOf(date)
}

export function createCompanionHomeController(home: HomeController) {
  const language = useLanguage()
  const platform = usePlatform()
  const [day, setDay] = createSignal(dayOf(new Date()))
  let privateDirPromise: Promise<string | null> | undefined
  const privateDir = () =>
    (privateDirPromise ??= (platform.privateProject ? platform.privateProject() : Promise.resolve(null)).then((dir) => dir || null))

  // Listing the home sessions is also the boot: it is what makes the private
  // location start, and with it the pet's own scheduler.
  const focusedConn = () => {
    const conn = home.server.focused()
    if (!conn || home.server.health(conn)?.healthy === false) return null
    return conn
  }
  // The list belongs to one server, and it only exists once that connection is
  // open. Reading this inside the effect below is what makes a reconnect or a
  // server switch re-list: `createResource` without a source reads once, forever.
  const liveKey = () => {
    const conn = focusedConn()
    if (!conn || home.server.context(conn).sdk.connection.status() !== "connected") return undefined
    return ServerConnection.key(conn)
  }
  const [homeSessions, { refetch }] = createResource(async () => {
    const conn = focusedConn()
    if (!conn) return []
    const dir = await privateDir()
    if (!dir) return []
    const page = await home.server.context(conn).sdk.api.session.list({ directory: dir, order: "desc", limit: 30 })
    return page.data.filter((session) => !session.parentID && (session.title ?? "").startsWith("大肥鱼"))
  })

  let listedFor = liveKey()
  createEffect(() => {
    const key = liveKey()
    if (key === undefined || key === listedFor) return
    listedFor = key
    void refetch()
  })

  const days = createMemo(() => (homeSessions() ?? []).map((session) => (session.title ?? "").slice("大肥鱼 · ".length)))
  const ready = () => !homeSessions.loading
  const current = createMemo(() => {
    const list = homeSessions() ?? []
    return list.find((session) => session.title === titleOf(day())) ?? list[0]
  })

  // The boot effect and a click can ask for the same day before the first create
  // returns, and "list then create" would then make two conversations for it.
  const pendingDay = new Map<string, Promise<SessionInfo | null>>()
  function ensureDay(wanted: string) {
    const pending = pendingDay.get(wanted)
    if (pending) return pending
    const run = findOrCreateDay(wanted).finally(() => pendingDay.delete(wanted))
    pendingDay.set(wanted, run)
    return run
  }
  async function findOrCreateDay(wanted: string): Promise<SessionInfo | null> {
    const conn = home.server.focused()
    const dir = await privateDir()
    if (!conn || !dir) return null
    const api = home.server.context(conn).sdk.api.session
    const page = await api.list({ directory: dir, order: "desc", limit: 30 })
    const existing = page.data.find((session) => !session.parentID && session.title === wanted)
    return existing ?? api.create({ title: wanted, location: { directory: dir } })
  }

  // The boot that wakes the companion: the moment the private project is
  // reachable, make sure today's session exists so the location starts and the
  // pet's own scheduler runs — whether or not the user ever opens it.
  createEffect(() => {
    const conn = home.server.focused()
    if (!conn || home.server.health(conn)?.healthy === false) return
    if (home.server.context(conn).sdk.connection.status() !== "connected") return
    void ensureDay(titleOf(day())).catch(() => undefined)
  })

  return {
    language,
    ready,
    days,
    day,
    current,
    canGoBack: () => days().length > 1,
    canGoForward: () => day() < dayOf(new Date()),
    goBack: () => setDay((value) => shiftDay(value, -1)),
    goForward: () => setDay((value) => shiftDay(value, 1)),
    open: () => {
      void (async () => {
        const session = await ensureDay(titleOf(day()))
        const conn = home.server.focused()
        const dir = await privateDir()
        if (!conn || !session || !dir) return
        home.project.openProjectSession(conn, dir, session)
      })()
    },
  }
}

export type CompanionHomeController = ReturnType<typeof createCompanionHomeController>

/** The entry: a distinct personal-conversation card, set apart from the work projects. */
export function CompanionHome(props: { controller: CompanionHomeController }) {
  const controller = props.controller
  return (
    <section
      data-component="companion-home"
      class="flex min-w-0 flex-col gap-1 rounded-[10px] border border-v2-border-border-subtle bg-v2-background-bg-layer-01/40 p-3"
    >
      <button
        type="button"
        data-action="companion-home-open"
        class="flex min-w-0 items-center gap-2 rounded-[6px] border-0 bg-transparent p-0 text-start disabled:opacity-50"
        onClick={controller.open}
        disabled={!controller.ready()}
      >
        <span class="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-v2-background-bg-layer-04 text-v2-icon-icon-base">
          <Icon name="sparkle" />
        </span>
        <span class="flex min-w-0 flex-col">
          <span class="truncate text-v2-text-text-base [font-weight:530]">
            {controller.language.t("home.companion.title")}
          </span>
          <span class="truncate text-[12px] leading-4 text-v2-text-text-muted [font-weight:440]">
            {controller.day()}
          </span>
        </span>
      </button>
      <Show when={controller.days().length > 1}>
        <div class="flex items-center justify-end gap-1 pt-1">
          <IconButton
            variant="ghost-muted"
            size="small"
            icon={<Icon name="chevron-left" />}
            aria-label={controller.language.t("home.companion.earlier")}
            disabled={!controller.canGoBack()}
            onClick={controller.goBack}
          />
          <span class="min-w-16 text-center text-[12px] leading-4 text-v2-text-text-muted [font-weight:440]">
            {controller.day()}
          </span>
          <IconButton
            variant="ghost-muted"
            size="small"
            icon={<Icon name="chevron-right" />}
            aria-label={controller.language.t("home.companion.later")}
            disabled={!controller.canGoForward()}
            onClick={controller.goForward}
          />
        </div>
      </Show>
    </section>
  )
}
