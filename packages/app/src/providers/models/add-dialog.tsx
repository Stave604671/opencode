import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { Switch } from "@opencode/ui/switch"
import { TextInput } from "@opencode/ui/text-input"
import type { Component, JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { For, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform, type LocalModelEntry } from "@/runtime/platform/platform"

const PROVIDERS = [
  { id: "vllm", label: "vLLM" },
  { id: "lmstudio", label: "LM Studio" },
  { id: "ollama", label: "Ollama" },
] as const

type ProbeModel = { id: string; context?: number }

const Field: Component<{ label: string; children: JSX.Element }> = (props) => (
  <label class="flex min-w-0 flex-col gap-1">
    <span class="text-11-regular text-v2-text-text-muted">{props.label}</span>
    {props.children}
  </label>
)

const Presets = (props: { values: Array<{ label: string; value: string }>; onPick: (value: string) => void }) => (
  <div class="flex flex-wrap items-center gap-1">
    <For each={props.values}>{(preset) => (
      <Button variant="ghost-muted" size="small" onClick={() => props.onPick(preset.value)}>
        {preset.label}
      </Button>
    )}</For>
  </div>
)

/**
 * Add or edit a local / OpenAI-compatible model on the gift build. The endpoint and key land in
 * the gift's private config, the model's budget and modalities on its config entry; the
 * built-in plugin re-discovers the endpoint, so a saved model appears without a restart.
 */
export function DialogAddModel(props: { entry?: LocalModelEntry; onSaved?: (entry: LocalModelEntry) => void }) {
  const dialog = useDialog()
  const language = useLanguage()
  const platform = usePlatform()

  const entry = () => props.entry
  const editing = () => !!entry()
  const initial = props.entry

  const [store, setStore] = createStore<{
    providerID: string
    baseURL: string
    apiKey: string
    modelID: string
    name: string
    context: string
    output: string
    tools: boolean
    image: boolean
    reasoning: boolean
    probing: boolean
    models: ProbeModel[]
    status: string
  }>({
    providerID: initial?.providerID ?? "vllm",
    baseURL: initial?.baseURL ?? "",
    apiKey: "",
    modelID: initial?.modelID ?? "",
    name: initial && initial.name !== initial.modelID ? initial.name : "",
    context: initial?.context ? String(initial.context) : "",
    output: initial?.output ? String(initial.output) : "",
    tools: initial?.tools ?? true,
    image: initial?.image ?? false,
    reasoning: initial?.reasoning ?? false,
    probing: false,
    models: [],
    status: "",
  })

  const pickContext = (value: string) => setStore({ context: value })
  const pickOutput = (value: string) => setStore({ output: value })

  async function test() {
    setStore({ probing: true, status: "" })
    const result = await platform.testLocalModel?.(store.baseURL, store.apiKey)
    if (!result) {
      setStore({ probing: false, status: language.t("dialog.addModel.noTest") })
      return
    }
    const first = result.models[0]
    setStore({
      probing: false,
      models: result.models,
      modelID: store.modelID || first?.id || "",
      context: store.context || (first?.context ? String(first.context) : ""),
      status: result.ok ? language.t("dialog.addModel.connected") : language.t("dialog.addModel.failed", { error: result.error ?? "?" }),
    })
  }

  async function save() {
    const baseURL = store.baseURL.trim()
    const modelID = store.modelID.trim()
    if (!baseURL || !modelID) {
      setStore({ status: language.t("dialog.addModel.needs") })
      return
    }
    const ok = await platform.writeLocalModel?.({
      providerID: store.providerID,
      baseURL,
      apiKey: store.apiKey,
      modelID,
      name: store.name.trim() || modelID,
      context: Number(store.context) || undefined,
      output: Number(store.output) || undefined,
      tools: store.tools,
      image: store.image,
      reasoning: store.reasoning,
    })
    if (!ok) {
      setStore({ status: language.t("dialog.addModel.saveFailed") })
      return
    }
    props.onSaved?.({
      providerID: store.providerID,
      baseURL,
      hasKey: store.apiKey.length > 0 || (entry()?.hasKey ?? false),
      modelID,
      name: store.name.trim() || modelID,
      context: Number(store.context) || undefined,
      output: Number(store.output) || undefined,
      tools: store.tools,
      image: store.image,
      reasoning: store.reasoning,
    })
    setStore({ status: language.t("dialog.addModel.saved") })
    setTimeout(() => dialog.close(), 900)
  }

  return (
    <Dialog class="max-w-[440px]">
      <DialogHeader>
        <DialogTitle>{editing() ? language.t("dialog.addModel.editTitle") : language.t("dialog.addModel.title")}</DialogTitle>
      </DialogHeader>
      <DialogBody class="flex flex-col gap-3">
        <Field label={language.t("dialog.addModel.provider")}>
          <select
            class="h-8 rounded-[6px] bg-v2-background-bg-layer-01 px-2 text-12-regular"
            value={store.providerID}
            onChange={(event) => setStore({ providerID: event.currentTarget.value })}
          >
            <For each={PROVIDERS}>{(provider) => <option value={provider.id}>{provider.label}</option>}</For>
          </select>
        </Field>

        <Field label={language.t("dialog.addModel.baseURL")}>
          <TextInput
            value={store.baseURL}
            placeholder={language.t("dialog.addModel.baseURLPlaceholder")}
            onInput={(event) => setStore({ baseURL: event.currentTarget.value })}
          />
        </Field>

        <Field label={language.t("dialog.addModel.apiKey")}>
          <TextInput
            value={store.apiKey}
            type="password"
            placeholder={editing() && (entry()?.hasKey ?? false)
              ? language.t("dialog.addModel.apiKeyKeep")
              : language.t("dialog.addModel.apiKeyNew")}
            onInput={(event) => setStore({ apiKey: event.currentTarget.value })}
          />
        </Field>

        <div class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <Button variant="neutral" size="small" disabled={store.probing} onClick={() => void test()}>
              {store.probing ? language.t("dialog.addModel.testing") : language.t("dialog.addModel.test")}
            </Button>
            <span class="min-w-0 flex-1 truncate text-11-regular text-v2-text-text-muted">{store.status}</span>
          </div>
          <Show when={store.models.length > 0}>
            <Field label={language.t("dialog.addModel.discovered")}>
              <select
                class="h-8 rounded-[6px] bg-v2-background-bg-layer-01 px-2 text-12-regular"
                value={store.modelID}
                onChange={(event) => {
                  const id = event.currentTarget.value
                  const found = store.models.find((model) => model.id === id)
                  setStore({
                    modelID: id,
                    context: found?.context ? String(found.context) : store.context,
                  })
                }}
              >
                <For each={store.models}>{(model) => <option value={model.id}>{model.id}</option>}</For>
              </select>
            </Field>
          </Show>
        </div>

        <div class="flex gap-2">
          <div class="min-w-0 flex-1">
            <Field label={language.t("dialog.addModel.model")}>
              <TextInput
                value={store.modelID}
                placeholder={language.t("dialog.addModel.modelPlaceholder")}
                onInput={(event) => setStore({ modelID: event.currentTarget.value })}
              />
            </Field>
          </div>
          <div class="min-w-0 flex-1">
            <Field label={language.t("dialog.addModel.name")}>
              <TextInput
                value={store.name}
                placeholder={language.t("dialog.addModel.namePlaceholder")}
                onInput={(event) => setStore({ name: event.currentTarget.value })}
              />
            </Field>
          </div>
        </div>

        <div class="flex gap-2">
          <div class="min-w-0 flex-1">
            <Field label={language.t("dialog.addModel.context")}>
              <TextInput
                value={store.context}
                numeric
                placeholder="245760"
                onInput={(event) => setStore({ context: event.currentTarget.value })}
              />
            </Field>
          </div>
          <div class="min-w-0 flex-1">
            <Field label={language.t("dialog.addModel.output")}>
              <TextInput
                value={store.output}
                numeric
                placeholder="16384"
                onInput={(event) => setStore({ output: event.currentTarget.value })}
              />
            </Field>
          </div>
        </div>

        <div class="flex flex-wrap gap-2">
          <Presets
            values={[
              { label: "32K", value: "32768" },
              { label: "128K", value: "131072" },
              { label: "256K", value: "262144" },
            ]}
            onPick={pickContext}
          />
          <Presets
            values={[
              { label: "8K", value: "8192" },
              { label: "16K", value: "16384" },
              { label: "32K", value: "32768" },
              { label: "64K", value: "65536" },
            ]}
            onPick={pickOutput}
          />
        </div>

        <div class="flex flex-wrap items-center gap-4">
          <Switch checked={store.tools} onChange={(checked) => setStore({ tools: checked })}>
            {language.t("dialog.addModel.tools")}
          </Switch>
          <Switch checked={store.image} onChange={(checked) => setStore({ image: checked })}>
            {language.t("dialog.addModel.image")}
          </Switch>
          <Switch checked={store.reasoning} onChange={(checked) => setStore({ reasoning: checked })}>
            {language.t("dialog.addModel.reasoning")}
          </Switch>
        </div>

        <div class="flex items-center justify-end gap-2">
          <Button variant="ghost-muted" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="neutral" onClick={() => void save()}>
            {language.t("common.save")}
          </Button>
        </div>
      </DialogBody>
    </Dialog>
  )
}
