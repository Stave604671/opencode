/**
 * Qwen4 reads its thinking control from `chat_template_kwargs.reasoning_effort` inside the chat template, not from
 * the top-level `reasoning_effort` OpenCode sends by default, so the generic variants never reach it. The template
 * also reads `enable_thinking`, and `false` there is equivalent to `reasoning_effort: "off"`. Each variant carries
 * the sampling set Qwen4 documents for its mode, so picking a variant switches thinking and sampling together. The
 * user may override the sampling keys below; overrides win over the per-mode defaults in every variant.
 */

/** The sampling keys the gift lets the user tune per Qwen4 model. */
export type LocalModelSampling = { temperature?: number; top_p?: number; presence_penalty?: number }

const QWEN4_THINKING = { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0.0, presence_penalty: 0.0, repetition_penalty: 1.0 }
const QWEN4_NON_THINKING = {
  temperature: 0.7,
  top_p: 0.8,
  top_k: 20,
  min_p: 0.0,
  presence_penalty: 1.5,
  repetition_penalty: 1.0,
}

/** Only the keys the user actually set, so an untouched field keeps its per-mode default. */
const samplingOverlay = (sampling: LocalModelSampling | undefined): Record<string, number> => {
  const overlay: Record<string, number> = {}
  if (typeof sampling?.temperature === "number") overlay.temperature = sampling.temperature
  if (typeof sampling?.top_p === "number") overlay.top_p = sampling.top_p
  if (typeof sampling?.presence_penalty === "number") overlay.presence_penalty = sampling.presence_penalty
  return overlay
}

export const qwen4Variants = (sampling?: LocalModelSampling) => {
  const overlay = samplingOverlay(sampling)
  return [
    {
      id: "off",
      body: {
        chat_template_kwargs: { reasoning_effort: "off", enable_thinking: false },
        ...QWEN4_NON_THINKING,
        ...overlay,
      },
    },
    { id: "low", body: { chat_template_kwargs: { reasoning_effort: "low" }, ...QWEN4_THINKING, ...overlay } },
    { id: "high", body: { chat_template_kwargs: { reasoning_effort: "high" }, ...QWEN4_THINKING, ...overlay } },
    { id: "xhigh", body: { chat_template_kwargs: { reasoning_effort: "xhigh" }, ...QWEN4_THINKING, ...overlay } },
  ]
}

/** Whether a model id names a Qwen4, whose thinking control needs the chat-template variants above. */
export const isQwen4 = (modelID: string) => /qwen4/i.test(modelID)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** The sampling keys the user changed, read back by diffing the stored variants against the documented defaults. */
export function readSampling(model: Record<string, unknown>): LocalModelSampling | undefined {
  const variants = Array.isArray(model.variants) ? model.variants : []
  const off = variants.find((item) => isRecord(item) && (item as { id?: unknown }).id === "off")
  if (!off) return undefined
  const body = (off as { body?: unknown }).body
  if (!isRecord(body) || !isRecord(body.chat_template_kwargs)) return undefined
  const sampling: LocalModelSampling = {}
  for (const key of ["temperature", "top_p", "presence_penalty"] as const) {
    const value = body[key]
    if (typeof value === "number" && value !== QWEN4_NON_THINKING[key]) sampling[key] = value
  }
  return Object.keys(sampling).length > 0 ? sampling : undefined
}