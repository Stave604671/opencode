import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Switch } from "@opencode/ui/switch"
import { TextInput } from "@opencode/ui/text-input"
import { createMemo, createSignal, For, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useModels } from "@/providers/models/models"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"

const keyOf = (providerID: string, modelID: string) => `${providerID}/${modelID}`

type CustomDraft = { open: boolean; providerID: string; modelID: string; context: string; output: string; image: boolean }
const emptyDraft = (): CustomDraft => ({ open: false, providerID: "", modelID: "", context: "128000", output: "8192", image: false })

/**
 * 大肥鱼's own model policy: an ordered allowlist applied to the personal page
 * only. Stored by the desktop outside the workspace, so her tools cannot edit it.
 * Also the place to add a custom model with a context budget and modalities,
 * since the catalog cannot sense those for a provider it does not know.
 */
export function SettingsPersonalModels() {
  const language = useLanguage()
  const platform = usePlatform()
  const models = useModels()
  const available = () => !!platform.getPersonalModels

  const [priority, setPriority] = createSignal<string[]>([])
  const [draft, setDraft] = createSignal<CustomDraft>(emptyDraft())
  const [error, setError] = createSignal("")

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

  async function saveCustom() {
    const value = draft()
    const providerID = value.providerID.trim()
    const modelID = value.modelID.trim()
    if (!providerID || !modelID) {
      setError("供应商 ID 和模型 ID 必填")
      return
    }
    if (!platform.writeModelConfig) {
      setError("当前环境不支持写入模型配置")
      return
    }
    const context = Number(value.context)
    const output = Number(value.output)
    const ok = await platform.writeModelConfig(providerID, modelID, {
      limit: { ...(context > 0 ? { context } : {}), ...(output > 0 ? { output } : {}) },
      capabilities: { input: { text: true, image: value.image }, output: { text: true } },
    })
    if (!ok) {
      setError("写入失败，检查 opencode.json 是否存在")
      return
    }
    add(keyOf(providerID, modelID))
    setDraft(emptyDraft())
    setError("")
  }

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

        <div class="flex flex-col gap-2">
          <Show
            when={draft().open}
            fallback={
              <Button variant="neutral" icon="plus" onClick={() => setDraft((value) => ({ ...value, open: true }))}>
                {language.t("settings.personalModels.addCustom")}
              </Button>
            }
          >
            <div class="flex flex-col gap-2">
              <TextInput
                value={draft().providerID}
                placeholder={language.t("settings.personalModels.providerPlaceholder")}
                onInput={(event) => setDraft((value) => ({ ...value, providerID: event.currentTarget.value }))}
              />
              <TextInput
                value={draft().modelID}
                placeholder={language.t("settings.personalModels.modelPlaceholder")}
                onInput={(event) => setDraft((value) => ({ ...value, modelID: event.currentTarget.value }))}
              />
              <TextInput
                value={draft().context}
                placeholder={language.t("settings.personalModels.contextPlaceholder")}
                onInput={(event) => setDraft((value) => ({ ...value, context: event.currentTarget.value }))}
              />
              <TextInput
                value={draft().output}
                placeholder={language.t("settings.personalModels.outputPlaceholder")}
                onInput={(event) => setDraft((value) => ({ ...value, output: event.currentTarget.value }))}
              />
              <div class="flex items-center gap-2">
                <Switch checked={draft().image} onChange={(checked) => setDraft((value) => ({ ...value, image: checked }))}>
                  {language.t("settings.personalModels.vision")}
                </Switch>
              </div>
              <Show when={error()}>
                <span class="text-11-regular text-v2-text-text-muted">{error()}</span>
              </Show>
              <div class="flex items-center gap-2">
                <Button variant="neutral" onClick={saveCustom}>
                  {language.t("common.save")}
                </Button>
                <Button variant="ghost-muted" onClick={() => { setDraft(emptyDraft()); setError("") }}>
                  {language.t("common.cancel")}
                </Button>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </Show>
  )
}
