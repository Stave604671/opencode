import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { For, Show, createMemo, createSignal } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform, type LocalModelEntry } from "@/runtime/platform/platform"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { DialogAddModel } from "@/providers/models/add-dialog"

/**
 * The local / OpenAI-compatible models the gift manages: add through the shared dialog, edit
 * and delete here, and remove an endpoint and everything under it. The keys never leave the
 * gift's private config.
 */
export function SettingsLocalModels() {
  const language = useLanguage()
  const dialog = useDialog()
  const platform = usePlatform()
  const enabled = () => !!platform.writeLocalModel

  const [entries, setEntries] = createSignal<LocalModelEntry[]>([])
  const [confirm, setConfirm] = createSignal<string | undefined>(undefined)
  const [importable, setImportable] = createSignal<Array<{ providerID: string; baseURL: string; models: number }>>([])
  const [note, setNote] = createSignal("")

  const reload = () => {
    void platform.getLocalModels?.().then(setEntries).catch(() => setEntries([]))
    void platform
      .listImportableProviders?.()
      .then(setImportable)
      .catch(() => setImportable([]))
  }
  if (enabled()) reload()

  const providers = createMemo(() => [...new Set(entries().map((entry) => entry.providerID))])

  async function importProviders() {
    const imported = (await platform.importLocalProviders?.()) ?? 0
    setNote(imported > 0 ? "" : language.t("settings.localModels.importNone"))
    reload()
  }

  function open(entry?: LocalModelEntry) {
    void dialog.push(
      () => (
        <DialogAddModel
          entry={entry}
          onSaved={(saved) => {
            reload()
            // A model added from settings is a personal model until filed otherwise.
            void platform.getPersonalModels?.().then((value) => {
              const key = `${saved.providerID}/${saved.modelID}`
              if (!value.priority.includes(key)) void platform.setPersonalModels?.({ priority: [...value.priority, key] })
            })
          }}
        />
      ),
      undefined,
      "gift-add-local-model",
    )
  }

  async function removeModel(entry: LocalModelEntry) {
    await platform.removeLocalModel?.(entry.providerID, entry.modelID)
    reload()
  }

  async function removeProvider(providerID: string) {
    setConfirm(undefined)
    await platform.removeLocalProvider?.(providerID)
    reload()
  }

  return (
    <Show when={enabled()}>
      <div data-component="settings-local-models" class="flex flex-col gap-3">
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 flex-col gap-1">
            <h3 class="settings-tab-title">{language.t("settings.localModels.title")}</h3>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.localModels.description")}</span>
          </div>
          <Button variant="neutral" size="small" icon="plus" onClick={() => open()}>
            {language.t("settings.localModels.add")}
          </Button>
        </div>

        <Show
          when={entries().length > 0}
          fallback={
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.localModels.empty")}</span>
          }
        >
          <SettingsList variant="catalog">
            <For each={entries()}>
              {(entry) => (
                <SettingsRow
                  title={entry.name}
                  description={`${entry.providerID} · ${
                    entry.hasKey
                      ? language.t("settings.localModels.endpointKey", { baseURL: entry.baseURL })
                      : entry.baseURL
                  }`}
                >
                  <div class="flex items-center gap-1">
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="edit" />}
                      title={language.t("settings.localModels.edit")}
                      aria-label={language.t("settings.localModels.edit")}
                      onClick={() => open(entry)}
                    />
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="close" />}
                      title={language.t("settings.localModels.remove")}
                      aria-label={language.t("settings.localModels.remove")}
                      onClick={() => void removeModel(entry)}
                    />
                  </div>
                </SettingsRow>
              )}
            </For>
          </SettingsList>

          <Show when={providers().length > 0}>
            <div class="flex flex-wrap gap-1">
              <For each={providers()}>
                {(providerID) => (
                  <Button variant="ghost-muted" size="small" onClick={() => setConfirm(providerID)}>
                    {language.t("settings.localModels.removeProvider", { provider: providerID })}
                  </Button>
                )}
              </For>
            </div>
          </Show>
        </Show>

        <div class="flex flex-wrap items-center gap-2">
          <Button variant="ghost-muted" size="small" onClick={() => void importProviders()}>
            {language.t("settings.localModels.import")}
          </Button>
          <Show when={importable().length > 0}>
            <span class="min-w-0 truncate text-11-regular text-v2-text-text-muted">
              {importable()
                .map((item) => item.providerID)
                .join(", ")}
            </span>
          </Show>
          <Show when={note()}>
            <span class="min-w-0 truncate text-11-regular text-v2-text-text-muted">{note()}</span>
          </Show>
        </div>
      </div>

      <Show when={confirm()}>
        {(provider) => (
          <Dialog class="max-w-[360px]">
            <DialogHeader>
              <DialogTitle>{language.t("settings.localModels.removeProvider", { provider: provider() })}</DialogTitle>
            </DialogHeader>
            <DialogBody class="flex flex-col gap-3">
              <span class="text-12-regular">{language.t("settings.localModels.confirm")}</span>
              <div class="flex items-center justify-end gap-2">
                <Button variant="ghost-muted" onClick={() => setConfirm(undefined)}>
                  {language.t("common.cancel")}
                </Button>
                <Button variant="danger" onClick={() => void removeProvider(provider())}>
                  {language.t("settings.localModels.confirmRemove")}
                </Button>
              </div>
            </DialogBody>
          </Dialog>
        )}
      </Show>
    </Show>
  )
}

