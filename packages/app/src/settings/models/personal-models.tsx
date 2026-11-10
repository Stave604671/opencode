import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { createMemo, createSignal, For, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useModels } from "@/providers/models/models"
import { DialogAddModel } from "@/providers/models/add-dialog"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"

const keyOf = (providerID: string, modelID: string) => `${providerID}/${modelID}`

/**
 * 大肥鱼's own model policy: an ordered allowlist applied to the personal page
 * only. Stored by the desktop outside the workspace, so her tools cannot edit it.
 * New local models are added through the shared add-model dialog.
 */
export function SettingsPersonalModels() {
  const language = useLanguage()
  const dialog = useDialog()
  const platform = usePlatform()
  const models = useModels()
  const available = () => !!platform.getPersonalModels

  const [priority, setPriority] = createSignal<string[]>([])

  if (platform.getPersonalModels) {
    void platform
      .getPersonalModels()
      .then((value) => setPriority(value.priority))
      .catch(() => undefined)
  }

  const labels = createMemo(() => {
    const map = new Map<string, string>()
    for (const item of models.list()) map.set(keyOf(item.provider.id, item.id), `${item.provider.name} · ${item.name}`)
    return map
  })

  const save = (next: string[]) => {
    setPriority(next)
    void platform.setPersonalModels?.({ priority: next })
  }
  const add = (key: string) => {
    if (!priority().includes(key)) save([...priority(), key])
  }
  const remove = (key: string) => save(priority().filter((value) => value !== key))
  const move = (key: string, delta: number) => {
    const list = [...priority()]
    const index = list.indexOf(key)
    const target = index + delta
    if (index < 0 || target < 0 || target >= list.length) return
    ;[list[index], list[target]] = [list[target], list[index]]
    save(list)
  }

  const rest = createMemo(() =>
    [...new Set(models.list().map((item) => keyOf(item.provider.id, item.id)))].filter((key) => !priority().includes(key)),
  )

  const openCustom = () =>
    void dialog.push(
      () => (
        <DialogAddModel
          onSaved={(entry) => add(keyOf(entry.providerID, entry.modelID))}
        />
      ),
      undefined,
      "gift-add-custom-model",
    )

  return (
    <Show when={available()}>
      <div data-component="settings-personal-models" class="flex flex-col gap-3">
        <div class="flex flex-col gap-1">
          <h3 class="settings-tab-title">{language.t("settings.personalModels.title")}</h3>
          <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.personalModels.description")}</span>
        </div>

        <Show when={priority().length > 0} fallback={<span class="text-11-regular text-v2-text-text-muted">{language.t("settings.personalModels.empty")}</span>}>
          <SettingsList variant="catalog">
            <For each={priority()}>
              {(key, index) => (
                <SettingsRow title={labels().get(key) ?? key} description={key}>
                  <div class="flex items-center gap-1">
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="chevron-up" />}
                      aria-label={language.t("settings.personalModels.up")}
                      disabled={index() === 0}
                      onClick={() => move(key, -1)}
                    />
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="chevron-down" />}
                      aria-label={language.t("settings.personalModels.down")}
                      disabled={index() === priority().length - 1}
                      onClick={() => move(key, 1)}
                    />
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="close" />}
                      aria-label={language.t("settings.personalModels.remove")}
                      onClick={() => remove(key)}
                    />
                  </div>
                </SettingsRow>
              )}
            </For>
          </SettingsList>
        </Show>

        <Show when={rest().length > 0}>
          <div class="flex flex-wrap gap-1">
            <For each={rest()}>
              {(key) => (
                <Button variant="ghost-muted" size="small" onClick={() => add(key)}>
                  {labels().get(key) ?? key}
                </Button>
              )}
            </For>
          </div>
        </Show>

        <Button variant="neutral" icon="plus" onClick={openCustom}>
          {language.t("settings.personalModels.addCustom")}
        </Button>
      </div>
    </Show>
  )
}
