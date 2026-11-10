import { Popover } from "@kobalte/core/popover"
import { For, Show, createEffect, createMemo, createResource, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { ProjectAvatar } from "@opencode/ui/project-avatar"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import type { HomeController } from "./model"

/**
 * 大肥鱼's home: a personal conversation set apart from the work projects. It is
 * still one session per day, but the sidebar only ever shows the day being read
 * — today by default — and a calendar picks any earlier day, so the list cannot
 * grow without bound as the days pile up.
 *
 * Listing the home sessions is also part of the boot: the private project's
 * location is only alive once a session exists in it, so ensuring today's
 * session is what starts the pet's own clock.
 */

const pad = (value: number) => String(value).padStart(2, "0")
const dayOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const titleOf = (day: string) => `大肥鱼 · ${day}`
const parseDay = (day: string) => new Date(`${day}T12:00:00`)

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

  const [homeSessions] = createResource(async () => {
    const conn = focusedConn()
    if (!conn) return []
    const dir = await privateDir()
    if (!dir) return []
    const page = await home.server.context(conn).sdk.api.session.list({ directory: dir, order: "desc", limit: 40 })
    return page.data.filter((session) => !session.parentID && (session.title ?? "").startsWith("大肥鱼"))
  })

  /** Every day that already has a conversation, newest first. */
  const days = createMemo(() =>
    (homeSessions() ?? [])
      .map((session) => (session.title ?? "").slice("大肥鱼 · ".length))
      .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)),
  )
  const recorded = createMemo(() => new Set(days()))
  const ready = () => !homeSessions.loading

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

  // The boot that wakes the companion: today's session must exist whether or
  // not the user looks at an earlier day.
  createEffect(() => {
    const conn = home.server.focused()
    if (!conn || home.server.health(conn)?.healthy === false) return
    if (home.server.context(conn).sdk.connection.status() !== "connected") return
    void ensureDay(titleOf(dayOf(new Date()))).catch(() => undefined)
  })

  return {
    language,
    ready,
    day,
    days,
    recorded,
    openDay: (date: string) => void openDay(date),
  }
}

export type CompanionHomeController = ReturnType<typeof createCompanionHomeController>

/** The "个人" section: one row for the day in view, and a calendar for history. */
export function CompanionHome(props: { controller: CompanionHomeController }) {
  const c = props.controller
  const language = c.language
  const [calendar, setCalendar] = createStore({ open: false, ...monthOf(parseDay(c.day())) })

  const today = () => dayOf(new Date())
  const monthLabel = createMemo(() =>
    new Intl.DateTimeFormat(language.intl(), { year: "numeric", month: "long" }).format(
      new Date(calendar.year, calendar.month, 1),
    ),
  )
  const weekdays = createMemo(() => {
    const format = new Intl.DateTimeFormat(language.intl(), { weekday: "narrow" })
    // Monday first: 2024-01-01 was a Monday.
    return Array.from({ length: 7 }, (_, index) => format.format(new Date(2024, 0, 1 + index)))
  })
  const cells = createMemo(() => {
    const offset = (new Date(calendar.year, calendar.month, 1).getDay() + 6) % 7
    const total = new Date(calendar.year, calendar.month + 1, 0).getDate()
    const now = today()
    const seen = c.recorded()
    return Array.from({ length: 42 }, (_, index) => {
      const number = index - offset + 1
      if (number < 1 || number > total) return undefined
      const value = `${calendar.year}-${pad(calendar.month + 1)}-${pad(number)}`
      return {
        value,
        number,
        future: value > now,
        hasHistory: seen.has(value),
        selected: value === c.day(),
        today: value === now,
      }
    })
  })
  const atCurrentMonth = () => {
    const now = parseDay(today())
    return calendar.year === now.getFullYear() && calendar.month === now.getMonth()
  }
  const shiftMonth = (delta: number) =>
    setCalendar(monthOf(new Date(calendar.year, calendar.month + delta, 1)))

  // Opening also follows the day being read, so the calendar starts on it.
  const openCalendar = (next: boolean) =>
    setCalendar({ open: next, ...(next ? monthOf(parseDay(c.day())) : {}) })

  const pick = (value: string) => {
    setCalendar("open", false)
    c.openDay(value)
  }

  return (
    <div data-component="companion-home" class="flex min-w-0 flex-col gap-1">
      <div class="flex h-7 min-w-0 shrink-0 items-center pl-1.5 pr-3">
        <div class="text-v2-text-text-muted [font-weight:530]">{language.t("home.companion.title")}</div>
        <div class="ms-auto">
          <Popover open={calendar.open} onOpenChange={openCalendar} placement="bottom-end" gutter={6}>
            <Popover.Trigger
              as="button"
              type="button"
              class="flex size-6 items-center justify-center rounded-[4px] text-v2-icon-icon-muted transition-colors duration-[120ms] ease-in-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:outline-none"
              aria-label={language.t("home.companion.calendar")}
              title={language.t("home.companion.calendar")}
            >
              <CalendarIcon />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                dir={language.direction()}
                class="z-50 rounded-[10px] bg-v2-background-bg-base p-2 shadow-[var(--v2-elevation-floating)] outline-none data-[expanded]:animate-in data-[expanded]:fade-in data-[expanded]:slide-in-from-top-2 duration-150 ease-out motion-reduce:animate-none"
              >
                <div class="flex w-[196px] flex-col gap-2">
                  <div class="flex items-center gap-1">
                    <span class="min-w-0 flex-1 truncate text-12-regular text-v2-text-text-base">{monthLabel()}</span>
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="chevron-left" />}
                      aria-label={language.t("home.companion.previousMonth")}
                      title={language.t("home.companion.previousMonth")}
                      onClick={() => shiftMonth(-1)}
                    />
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="chevron-right" />}
                      aria-label={language.t("home.companion.nextMonth")}
                      title={language.t("home.companion.nextMonth")}
                      disabled={atCurrentMonth()}
                      onClick={() => shiftMonth(1)}
                    />
                  </div>
                  <div class="grid grid-cols-7 gap-0.5">
                    <For each={weekdays()}>
                      {(label) => (
                        <span class="flex h-6 items-center justify-center text-11-regular text-v2-text-text-faint">
                          {label}
                        </span>
                      )}
                    </For>
                    <For each={cells()}>
                      {(cell) => (
                        <Show when={cell} fallback={<span class="size-7" />}>
                          {(value) => (
                            <button
                              type="button"
                              data-component="companion-calendar-day"
                              data-selected={value().selected ? "" : undefined}
                              data-today={value().today ? "" : undefined}
                              class="
                                relative flex size-7 items-center justify-center rounded-[6px] bg-transparent tabular-nums
                                text-12-regular text-v2-text-text-muted transition-colors duration-[120ms] ease-in-out
                                hover:bg-v2-background-bg-layer-02 hover:text-v2-text-text-base
                                data-[selected]:bg-v2-background-bg-layer-03 data-[selected]:text-v2-text-text-base
                                data-[today]:[box-shadow:inset_0_0_0_0.5px_var(--v2-border-border-muted)]
                                disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-v2-text-text-muted
                                focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:outline-none
                              "
                              disabled={value().future}
                              aria-label={language.t(
                                value().hasHistory ? "home.companion.dayWithHistory" : "home.companion.dayWithoutHistory",
                                { date: value().value },
                              )}
                              aria-current={value().today ? "date" : undefined}
                              onClick={() => pick(value().value)}
                            >
                              {value().number}
                              <Show when={value().hasHistory}>
                                <span
                                  data-slot="companion-calendar-dot"
                                  class="pointer-events-none absolute bottom-[3px] size-[3px] rounded-full bg-v2-text-text-faint"
                                />
                              </Show>
                            </button>
                          )}
                        </Show>
                      )}
                    </For>
                  </div>
                  <button
                    type="button"
                    class="flex h-6 w-full items-center justify-center rounded-[6px] text-11-regular text-v2-text-text-muted transition-colors duration-[120ms] ease-in-out hover:bg-v2-background-bg-layer-02 hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:outline-none disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-v2-text-text-muted"
                    disabled={c.day() === today()}
                    onClick={() => pick(today())}
                  >
                    {language.t("home.companion.jumpToday")}
                  </button>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover>
        </div>
      </div>

      <div class="flex min-w-0 flex-col gap-1 pr-3">
        <div class="group/personal relative flex h-7 min-w-0 items-center rounded-[6px]">
          <button
            type="button"
            data-component="companion-home-row"
            data-selected={c.day() === today() ? "" : undefined}
            aria-current={c.day() === today() ? "date" : undefined}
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
            onClick={() => c.openDay(c.day())}
          >
            <ProjectAvatar fallback="鱼" variant="blue" />
            <span data-slot="home-row-label" class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
              {c.day() === today() ? language.t("home.companion.today") : c.day()}
            </span>
            <Show when={c.day() === today()}>
              <span class="shrink-0 text-11-regular text-v2-text-text-faint">{c.day()}</span>
            </Show>
          </button>
        </div>
      </div>
    </div>
  )
}

function monthOf(date: Date) {
  return { year: date.getFullYear(), month: date.getMonth() }
}

const CalendarIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M5.5 1.5V4M10.5 1.5V4M1.5 7H14.5M1.5 4.5C1.5 3.94772 1.94772 3.5 2.5 3.5H13.5C14.0523 3.5 14.5 3.94772 14.5 4.5V13.5C14.5 14.0523 14.0523 14.5 13.5 14.5H2.5C1.94772 14.5 1.5 14.0523 1.5 13.5V4.5Z"
      stroke="currentColor"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
)
