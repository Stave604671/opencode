import { describe, expect, test } from "bun:test"
import { isQwen4, qwen4Variants, readSampling } from "./qwen4-variants"

describe("qwen4-variants", () => {
  test.each([
    ["qwen4-35b-fp8", true],
    ["Qwen4-35B-A3B", true],
    ["my-qwen4-proxy", true],
    ["qwen3.8-27b", false],
    ["Qwen3.8-27B-FP8", false],
    ["deepseek-v4", false],
  ])("detects %s as Qwen4: %s", (modelID, expected) => {
    expect(isQwen4(modelID)).toBe(expected)
  })

  test("off variant disables thinking through the chat template with the documented non-thinking sampling", () => {
    const off = qwen4Variants().find((item) => item.id === "off")
    expect(off?.body).toEqual({
      chat_template_kwargs: { reasoning_effort: "off", enable_thinking: false },
      temperature: 0.7,
      top_p: 0.8,
      top_k: 20,
      min_p: 0.0,
      presence_penalty: 1.5,
      repetition_penalty: 1.0,
    })
  })

  test.each(["low", "high", "xhigh"])("%s keeps the documented thinking sampling", (id) => {
    const variant = qwen4Variants().find((item) => item.id === id)
    expect(variant?.body).toEqual({
      chat_template_kwargs: { reasoning_effort: id },
      temperature: 1.0,
      top_p: 0.95,
      top_k: 20,
      min_p: 0.0,
      presence_penalty: 0.0,
      repetition_penalty: 1.0,
    })
  })

  test("user sampling overrides win in every variant", () => {
    const variants = qwen4Variants({ temperature: 0.3, presence_penalty: 2 })
    const off = variants.find((item) => item.id === "off")
    const high = variants.find((item) => item.id === "high")
    expect(off?.body?.temperature).toBe(0.3)
    expect(off?.body?.presence_penalty).toBe(2)
    // Untouched keys keep their per-mode defaults.
    expect(off?.body?.top_p).toBe(0.8)
    expect(high?.body?.temperature).toBe(0.3)
    expect(high?.body?.top_p).toBe(0.95)
  })

  test("readSampling recovers only the keys the user changed", () => {
    const plain = { variants: qwen4Variants() }
    expect(readSampling(plain)).toBeUndefined()

    const tuned = { variants: qwen4Variants({ temperature: 0.3, presence_penalty: 2 }) }
    expect(readSampling(tuned)).toEqual({ temperature: 0.3, presence_penalty: 2 })

    expect(readSampling({})).toBeUndefined()
    expect(readSampling({ variants: [] })).toBeUndefined()
  })
})