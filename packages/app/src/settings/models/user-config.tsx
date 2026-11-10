import { Button } from "@opencode/ui/button"
import { Textarea } from "@opencode/ui/textarea"
import { Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"

/**
 * The user's own opencode config, which the gift reads alongside its private one. An endpoint
 * declared there comes back after removal, so the file is editable in place: saving writes the
 * text verbatim, keeps comments intact, and backs up the previous file.
 */
export function SettingsUserConfig() {
  const language = useLanguage()
  const platform = usePlatform()
  const [state, setState] = createStore<{
    file: string
    saved: string
    text: string
    exists: boolean
    note: "saved" | "invalid" | "failed" | undefined
  }>({ file: "", saved: "", text: "", exists: false, note: undefined })

  const load = () => {
    const read = platform.readUserConfig
    if (!read) return
    void read()
      .then((config) =>
        setState({ file: config.file, saved: config.text, text: config.text, exists: config.exists, note: undefined }),
      )
      .catch(() => setState("note", "failed"))
  }
  load()

  const dirty = () => state.text !== state.saved

  async function save() {
    const written = await platform.writeUserConfig?.(state.text).catch(() => undefined)
    if (!written?.ok) {
      setState("note", written?.error === "disabled" ? "failed" : "invalid")
      return
    }
    setState({ saved: state.text, note: "saved" })
  }

  return (
    <Show when={platform.readUserConfig}>
      <div data-component="settings-user-config" class="flex flex-col gap-3">
        <div class="flex flex-col gap-1">
          <h3 class="settings-tab-title">{language.t("settings.userConfig.title")}</h3>
          <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.userConfig.description")}</span>
          <Show when={state.file}>
            <code class="break-all text-11-regular text-v2-text-text-muted">{state.file}</code>
          </Show>
        </div>

        <Textarea
          class="!w-full [&_[data-slot=textarea-v2-textarea]]:font-mono"
          rows={14}
          value={state.text}
          invalid={state.note === "invalid"}
          aria-label={language.t("settings.userConfig.title")}
          spellcheck={false}
          onInput={(event) => setState({ text: event.currentTarget.value, note: undefined })}
        />

        <div class="flex flex-wrap items-center gap-2">
          <Button variant="neutral" size="small" disabled={!dirty()} onClick={() => void save()}>
            {language.t("settings.userConfig.save")}
          </Button>
          <Button variant="ghost-muted" size="small" disabled={!dirty()} onClick={load}>
            {language.t("settings.userConfig.reload")}
          </Button>
          <Show when={state.note}>
            {(note) => (
              <span class="min-w-0 truncate text-11-regular text-v2-text-text-muted">
                {language.t(
                  note() === "saved"
                    ? "settings.userConfig.saved"
                    : note() === "invalid"
                      ? "settings.userConfig.invalid"
                      : "settings.userConfig.failed",
                )}
              </span>
            )}
          </Show>
        </div>
      </div>
    </Show>
  )
}
