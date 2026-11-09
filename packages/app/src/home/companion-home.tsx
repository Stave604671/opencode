import { For } from "solid-js"
import { createEffect, createMemo, createResource, createSignal } from "solid-js"
import { ProjectAvatar } from "@opencode/ui/project-avatar"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import type { HomeController } from "./model"

/**
 * 大肥鱼's home: a personal conversation set apart from the work projects, laid
 * out like one more project section — a "个人" heading over day rows. It is one
 * session per day, and it doubles as the boot that wakes the companion: the
 * private project's location is only alive once a session exists in it, so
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

  const focusedConn = () => {
    const conn = home.server.focused()
    if (!conn || home.server.health(conn)?.healthy === false) return null
    return conn
  }

  // Listing the home sessions is also part of the boot: it is what makes the
  // private location start, and with it the pet's own scheduler.
  const [homeSessions] = createResource(async () => {
    const conn = focusedConn()
    if (!conn) return []
    const dir = await privateDir()
    if (!dir) return []
    const page = await home.server.context(conn).sdk.api.session.list({ directory: dir, order: "desc", limit: 40 })
    return page.data.filter((session) => !session.parentID && (session.title ?? "").startsWith("大肥鱼"))
  })

  const days = createMemo(() =>
    (homeSessions() ?? [])
      .map((session) => (session.title ?? "").slice("大肥鱼 · ".length))
      .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)),
  )
  const ready = () => !homeSessions.loading

  // The selected day first, then every day that already has a conversation.
  const rows = createMemo(() => {
    const seen = new Set<string>()
    const list: string[] = []
    for (const value of [day(), ...days()]) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || seen.has(value)) continue
      seen.add(value)
      list.push(value)
    }
    return list.slice(0, 8)
  })

  async function ensureDay(wanted: string) {
    const conn = home.server.focused()
    const dir = await privateDir()
    if (!conn || !dir) return null
    const api = home.server.context(conn).sdk.api.session
    const page = await api.list({ directory: dir, order: "desc", limit: 40 })
    const existing = page.data.find((session) => !session.parentID && session.title === wanted)
    return existing ?? api.create({ title: wanted, location: { directory: dir } })
  }

  async function openDay(date: string) {
    const session = await ensureDay(titleOf(date))
    const conn = home.server.focused()
    const dir = await privateDir()
    if (!conn || !session || !dir) return
    setDay(date)
    home.project.openProjectSession(conn, dir, session)
    // The personal page runs on the first model in 大肥鱼's allowlist.
    const first = (await platform.getPersonalModels?.())?.priority?.[0]
    const slash = first ? first.indexOf("/") : -1
    if (first && slash > 0) {
      void home.server
        .context(conn)
        .sdk.api.session.switchModel({
          sessionID: session.id,
          model: { providerID: first.slice(0, slash), id: first.slice(slash + 1) },
        })
        .catch(() => undefined)
    }
  }

  // The boot that wakes the companion: the moment the private project is
  // reachable, make sure today's session exists so the location starts and the
  // pet's own scheduler runs, whether or not the user ever opens it.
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
    rows,
    canGoBack: () => days().length > 1,
    canGoForward: () => day() < dayOf(new Date()),
    goBack: () => setDay((value) => shiftDay(value, -1)),
    goForward: () => setDay((value) => shiftDay(value, 1)),
    open: () => void openDay(day()),
    openDay: (date: string) => void openDay(date),
  }
}

export type CompanionHomeController = ReturnType<typeof createCompanionHomeController>

/** The "个人" section: a Projects-style heading over one row per day. */
export function CompanionHome(props: { controller: CompanionHomeController }) {
  const c = props.controller
  return (
    <div data-component="companion-home" class="flex min-w-0 flex-col gap-1">
      <div class="flex h-7 min-w-0 shrink-0 items-center pl-1.5 pr-3">
        <div class="text-v2-text-text-muted [font-weight:530]">{c.language.t("home.companion.title")}</div>
      </div>
      <div class="flex min-w-0 flex-col gap-1 pr-3">
        <For each={c.rows()}>
          {(date) => (
            <div class="group/personal relative flex h-7 min-w-0 items-center rounded-[6px]">
              <button
                type="button"
                data-component="companion-home-row"
                data-selected={date === c.day() ? "" : undefined}
                aria-current={date === c.day() ? "date" : undefined}
                class="
                  flex h-7 min-w-0 w-full shrink-0 cursor-default items-center gap-2 rounded-[6px] bg-transparent px-1.5 text-left
                  text-v2-text-text-muted [font-weight:440] transition-[background-color,color,box-shadow] duration-[120ms] ease-in-out
                  hover:bg-v2-background-bg-layer-01 hover:text-v2-text-text-base
                  data-[selected]:bg-v2-background-bg-layer-03 data-[selected]:text-v2-text-text-base
                  data-[selected]:hover:bg-v2-background-bg-layer-03
                  focus-visible:bg-v2-background-bg-layer-01 focus-visible:text-v2-text-text-base focus-visible:outline-none
                  focus-visible:[box-shadow:inset_0_0_0_0.5px_var(--v2-border-border-muted)]
                "
                disabled={!c.ready()}
                onClick={() => c.openDay(date)}
              >
                <ProjectAvatar fallback="鱼" variant="blue" />
                <span data-slot="home-row-label" class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
                  {date}
                </span>
              </button>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}
