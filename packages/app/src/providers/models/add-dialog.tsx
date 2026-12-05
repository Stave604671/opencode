import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Divider } from "@opencode/ui/divider"
import { Select } from "@opencode/ui/select"
import { Switch } from "@opencode/ui/switch"
import { TextInput } from "@opencode/ui/text-input"
import type { Component, JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { For, Show, createMemo } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform, type LocalModelEntry } from "@/runtime/platform/platform"

const PROVIDERS = [
  { id: "vllm", label: "vLLM" },
  { id: "lmstudio", label: "LM Studio" },
  { id: "ollama", label: "Ollama" },
  { id: "llamacpp", label: "llama.cpp" },
] as const

type ProbeModel = { id: string; context?: number }
type Tone = "muted" | "success" | "danger"

const toneClass = (tone: Tone) =>
  tone === "success" ? "text-v2-state-fg-success" : tone === "danger" ? "text-v2-state-fg-danger" : "text-v2-text-text-muted"

/** One labelled row: the label stays in a fixed column so the form reads as a table, not a stack. */
const Row: Component<{ label: string; hint?: string; children: JSX.Element }> = (props) => (
  <div class="grid grid-cols-[92px_minmax(0,1fr)] items-start gap-x-3 gap-y-1">
    <span class="pt-2 text-12-regular text-v2-text-text-muted">{props.label}</span>
    <div class="flex min-w-0 flex-col gap-1.5">
      {props.children}
      <Show when={props.hint}>
        <span class="text-11-regular text-v2-text-text-muted">{props.hint}</span>
      </Show>
    </div>
  </div>
)

const Section: Component<{ title: string; children: JSX.Element }> = (props) => (
  <div class="flex flex-col gap-3">
    <div class="flex items-center gap-3">
      <span class="text-11-regular uppercase tracking-[0.08em] text-v2-text-text-faint">{props.title}</span>
      <Divider class="flex-1" />
    </div>
    {props.children}
  </div>
)

const Presets = (props: { values: Array<{ label: string; value: string }>; onPick: (value: string) => void }) => (
  <div class="flex flex-wrap items-center gap-1">
    <For each={props.values}>
      {(preset) => (
        <Button variant="ghost-muted" size="small" onClick={() => props.onPick(preset.value)}>
          {preset.label}
        </Button>
      )}
    </For>
  </div>
)

/**
 * Add or edit a local / OpenAI-compatible model on the gift build. The endpoint and key are stored
 * on the model's own entry, so one provider id can hold models pointing at different servers and
 * editing one never moves another. The provider keeps the first endpoint as its default.
 */
export function DialogAddModel(props: { entry?: LocalModelEntry; onSaved?: (entry: LocalModelEntry) => void }) {
  const dialog = useDialog()
  const language = useLanguage()
  const platform = usePlatform()

  const entry = () => props.entry
  const editing = () => !!entry()
  const initial = props.entry
  // A model imported from the user's own config has a provider id that is not one of the built-ins.
  const initialCustom = !!initial && !PROVIDERS.some((provider) => provider.id === initial.providerID)

  const [store, setStore] = createStore<{
    providerID: string
    customID: string
    baseURL: string
    apiKey: string
    modelID: string
    name: string
    context: string
    output: string
    tools: boolean
    image: boolean
    reasoning: boolean
    temperature: string
    topP: string
    presencePenalty: string
    probing: boolean
    saving: boolean
    discovered: ProbeModel[]
    testStatus: string
    testTone: Tone
    error: string
  }>({
    providerID: initialCustom ? "custom" : (initial?.providerID ?? "vllm"),
    customID: initialCustom ? initial.providerID : "",
    baseURL: initial?.baseURL ?? "",
    apiKey: "",
    modelID: initial?.modelID ?? "",
    name: initial && initial.name !== initial.modelID ? initial.name : "",
    context: initial?.context ? String(initial.context) : "",
    output: initial?.output ? String(initial.output) : "",
    tools: initial?.tools ?? true,
    image: initial?.image ?? false,
    reasoning: initial?.reasoning ?? false,
    temperature: initial?.sampling?.temperature !== undefined ? String(initial.sampling.temperature) : "",
    topP: initial?.sampling?.top_p !== undefined ? String(initial.sampling.top_p) : "",
    presencePenalty: initial?.sampling?.presence_penalty !== undefined ? String(initial.sampling.presence_penalty) : "",
    probing: false,
    saving: false,
    discovered: [],
    testStatus: "",
    testTone: "muted",
    error: "",
  })

  const providerID = () => (store.providerID === "custom" ? store.customID.trim() : store.providerID)
  /** Qwen4 models get chat-template thinking variants plus editable sampling defaults. */
  const qwen4 = () => /qwen4/i.test(store.modelID)
  const samplingInput = () => {
    const parse = (value: string) => (value.trim() === "" ? undefined : Number(value.trim()))
    const sampling = {
      temperature: parse(store.temperature),
      top_p: parse(store.topP),
      presence_penalty: parse(store.presencePenalty),
    }
    return Object.fromEntries(Object.entries(sampling).filter(([, value]) => value !== undefined && Number.isFinite(value)))
  }
  const providerOptions = createMemo(() => [
    ...PROVIDERS.map((provider) => ({ id: provider.id, label: provider.label })),
    { id: "custom", label: language.t("dialog.addModel.customProvider") },
  ])
  const providerValid = () => /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(providerID())
  const canSave = () =>
    providerValid() && store.baseURL.trim().length > 0 && store.modelID.trim().length > 0 && !store.saving

  async function test() {
    setStore({ probing: true, testStatus: "", testTone: "muted" })
    const result = await platform.testLocalModel?.(store.baseURL, store.apiKey)
    if (!result) {
      setStore({ probing: false, testStatus: language.t("dialog.addModel.noTest"), testTone: "danger" })
      return
    }
    const first = result.models[0]
    setStore({
      probing: false,
      discovered: result.models,
      modelID: store.modelID || first?.id || "",
      context: store.context || (first?.context ? String(first.context) : ""),
      testStatus: result.ok
        ? language.t("dialog.addModel.connected")
        : language.t("dialog.addModel.failed", { error: result.error ?? "?" }),
      testTone: result.ok ? "success" : "danger",
    })
  }

  async function save() {
    if (!canSave()) {
      if (!store.saving) setStore({ error: language.t("dialog.addModel.needs") })
      return
    }
    const baseURL = store.baseURL.trim()
    const modelID = store.modelID.trim()
    const name = store.name.trim() || modelID

    setStore({ saving: true, error: "" })
    try {
      const ok = await platform.writeLocalModel?.({
        providerID: providerID(),
        baseURL,
        apiKey: store.apiKey,
        modelID,
        name,
        context: Number(store.context) || undefined,
        output: Number(store.output) || undefined,
        tools: store.tools,
        image: store.image,
        reasoning: store.reasoning,
        sampling: qwen4() ? samplingInput() : undefined,
      })
      if (!ok) {
        setStore({ saving: false, error: language.t("dialog.addModel.saveFailed") })
        return
      }
      // Read it back before claiming success: a write the list cannot see is not saved.
      const stored = await platform.getLocalModels?.()
      if (stored && !stored.some((item) => item.providerID === providerID() && item.modelID === modelID)) {
        setStore({ saving: false, error: language.t("dialog.addModel.verifyFailed") })
        return
      }
      // A renamed model would otherwise linger under its old id.
      if (editing() && entry() && entry()!.modelID !== modelID) {
        await platform.removeLocalModel?.(entry()!.providerID, entry()!.modelID)
      }
      props.onSaved?.({
        providerID: providerID(),
        baseURL,
        hasKey: store.apiKey.length > 0 || (entry()?.hasKey ?? false),
        modelID,
        name,
        context: Number(store.context) || undefined,
        output: Number(store.output) || undefined,
        tools: store.tools,
        image: store.image,
        reasoning: store.reasoning,
        sampling: qwen4() ? samplingInput() : undefined,
      })
      dialog.close()
    } catch (error) {
      setStore({
        saving: false,
        error: language.t("dialog.addModel.saveError", { error: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  return (
    <Dialog fit containerClass="!w-[520px]">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t(editing() ? "dialog.addModel.editTitle" : "dialog.addModel.title")}
          description={language.t("dialog.addModel.description")}
        />
      </DialogHeader>
      <DialogBody>
        <div
          data-scrollable
          class="flex flex-col gap-4 px-4 pb-1"
          style={{ "max-height": "min(560px, calc(100vh - 260px))", "overflow-y": "auto" }}
        >
          <Section title={language.t("dialog.addModel.section.connection")}>
            <Row
              label={language.t("dialog.addModel.provider")}
              hint={
                editing()
                  ? language.t("dialog.addModel.providerLocked")
                  : store.providerID === "custom"
                    ? language.t("dialog.addModel.customHint")
                    : undefined
              }
            >
              <Select
                class="!w-full"
                options={providerOptions()}
                current={providerOptions().find((provider) => provider.id === store.providerID)}
                value={(provider) => provider.id}
                label={(provider) => provider.label}
                disabled={editing()}
                onSelect={(provider) => provider && setStore({ providerID: provider.id })}
              />
              <Show when={store.providerID === "custom"}>
                <TextInput
                  value={store.customID}
                  placeholder={language.t("dialog.addModel.customIDPlaceholder")}
                  onInput={(event) => setStore({ customID: event.currentTarget.value })}
                />
              </Show>
            </Row>

            <Row label={language.t("dialog.addModel.baseURL")}>
              <TextInput
                value={store.baseURL}
                autofocus={!editing()}
                placeholder={language.t("dialog.addModel.baseURLPlaceholder")}
                onInput={(event) => setStore({ baseURL: event.currentTarget.value })}
              />
            </Row>

            <Row label={language.t("dialog.addModel.apiKey")}>
              <TextInput
                value={store.apiKey}
                type="password"
                placeholder={
                  editing() && (entry()?.hasKey ?? false)
                    ? language.t("dialog.addModel.apiKeyKeep")
                    : language.t("dialog.addModel.apiKeyNew")
                }
                onInput={(event) => setStore({ apiKey: event.currentTarget.value })}
              />
            </Row>

            <div class="grid grid-cols-[92px_minmax(0,1fr)] items-start gap-x-3">
              <span />
              <div class="flex min-w-0 items-center gap-2">
                <Button variant="neutral" size="small" disabled={store.probing || !store.baseURL.trim()} onClick={() => void test()}>
                  {store.probing ? language.t("dialog.addModel.testing") : language.t("dialog.addModel.test")}
                </Button>
                <Show when={store.testStatus}>
                  <span class={`min-w-0 flex-1 truncate text-11-regular ${toneClass(store.testTone)}`}>
                    {store.testStatus}
                  </span>
                </Show>
              </div>
            </div>
          </Section>

          <Section title={language.t("dialog.addModel.section.model")}>
            <Row label={language.t("dialog.addModel.model")}>
              <TextInput
                value={store.modelID}
                placeholder={language.t("dialog.addModel.modelPlaceholder")}
                onInput={(event) => setStore({ modelID: event.currentTarget.value })}
              />
            </Row>

            <Show when={store.discovered.length > 0}>
              <Row label={language.t("dialog.addModel.discovered")}>
                <Select
                  class="!w-full"
                  options={store.discovered}
                  current={store.discovered.find((model) => model.id === store.modelID)}
                  value={(model) => model.id}
                  label={(model) => model.id}
                  onSelect={(model) => {
                    if (!model) return
                    setStore({
                      modelID: model.id,
                      context: model.context ? String(model.context) : store.context,
                    })
                  }}
                />
              </Row>
            </Show>

            <Row label={language.t("dialog.addModel.name")}>
              <TextInput
                value={store.name}
                placeholder={language.t("dialog.addModel.namePlaceholder")}
                onInput={(event) => setStore({ name: event.currentTarget.value })}
              />
            </Row>

            <Row label={language.t("dialog.addModel.context")}>
              <TextInput
                value={store.context}
                numeric
                placeholder="131072"
                onInput={(event) => setStore({ context: event.currentTarget.value })}
              />
              <Presets
                values={[
                  { label: "32K", value: "32768" },
                  { label: "128K", value: "131072" },
                  { label: "256K", value: "262144" },
                ]}
                onPick={(value) => setStore({ context: value })}
              />
            </Row>

            <Row label={language.t("dialog.addModel.output")}>
              <TextInput
                value={store.output}
                numeric
                placeholder="16384"
                onInput={(event) => setStore({ output: event.currentTarget.value })}
              />
              <Presets
                values={[
                  { label: "8K", value: "8192" },
                  { label: "16K", value: "16384" },
                  { label: "32K", value: "32768" },
                ]}
                onPick={(value) => setStore({ output: value })}
              />
            </Row>
          </Section>

          <Section title={language.t("dialog.addModel.section.capabilities")}>
            <div class="grid grid-cols-3 gap-2">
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
          </Section>

          <Show when={qwen4()}>
            <Section title={language.t("dialog.addModel.sampling")}>
              <span class="text-11-regular text-v2-text-text-muted">{language.t("dialog.addModel.samplingHint")}</span>
              <Row label={language.t("dialog.addModel.temperature")}>
                <TextInput
                  value={store.temperature}
                  numeric
                  placeholder="1.0 / 0.7"
                  onInput={(event) => setStore({ temperature: event.currentTarget.value })}
                />
              </Row>
              <Row label={language.t("dialog.addModel.topP")}>
                <TextInput
                  value={store.topP}
                  numeric
                  placeholder="0.95 / 0.80"
                  onInput={(event) => setStore({ topP: event.currentTarget.value })}
                />
              </Row>
              <Row label={language.t("dialog.addModel.presencePenalty")}>
                <TextInput
                  value={store.presencePenalty}
                  numeric
                  placeholder="0.0 / 1.5"
                  onInput={(event) => setStore({ presencePenalty: event.currentTarget.value })}
                />
              </Row>
            </Section>
          </Show>
        </div>
      </DialogBody>
      <DialogFooter>
        <Show when={store.error}>
          <span class="me-auto min-w-0 self-center text-11-regular text-v2-state-fg-danger">{store.error}</span>
        </Show>
        <Button variant="ghost-muted" onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button variant="contrast" disabled={!canSave()} onClick={() => void save()}>
          {store.saving ? language.t("dialog.addModel.saving") : language.t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
