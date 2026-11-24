import { describe, expect, test } from "bun:test"
import { previewVersion, versionChannel } from "../src/version"

describe("previewVersion", () => {
  // The hosted free tier rejects clients below 1.18.0 and reads a `0.0.0-*` version as one of them, so a preview
  // build has to lead with the released version it was built from.
  test.each([
    { base: "2.2.0", channel: "gift", build: "202611240629", expected: "2.2.0-gift-202611240629" },
    { base: "2.2.0", channel: "dev", build: "21180", expected: "2.2.0-dev-21180" },
    { base: "2.2.0", channel: "beta", build: "21180.2", expected: "2.2.0-beta-21180.2" },
    { base: "2.2.0", channel: "preview-a", build: "3", expected: "2.2.0-preview-a-3" },
    { base: "2.2.0", channel: "preview.a", build: "3", expected: "2.2.0-preview.a-3" },
    { base: "2.2.0", channel: "user/name", build: "3", expected: "2.2.0-user-name-3" },
  ])("$channel $build from $base", (input) => {
    expect(previewVersion(input.base, input.channel, input.build)).toBe(input.expected)
  })

  test("requires a released base version", () => {
    expect(() => previewVersion(undefined, "gift", "1")).toThrow()
    expect(() => previewVersion("0.0.0-gift-1", "gift", "1")).toThrow()
    expect(() => previewVersion("v2.2.0", "gift", "1")).toThrow()
  })
})

describe("versionChannel", () => {
  test.each([
    { version: "2.2.0-gift-202611240629", expected: "gift" },
    { version: "2.2.0-dev-21180", expected: "dev" },
    { version: "2.2.0-beta-21180.2", expected: "beta" },
    { version: "2.2.0-preview-a-3", expected: "preview-a" },
    // The channel is greedy, so a name that ends in a number keeps it.
    { version: "2.2.0-fix-2-123", expected: "fix-2" },
    // Versions from builds before preview versions carried the base version.
    { version: "0.0.0-gift-202611151758", expected: "gift" },
    { version: "0.0.0-dev-19977", expected: "dev" },
    { version: "2.2.0", expected: undefined },
    { version: "2.2.0-beta.1", expected: undefined },
    { version: "local", expected: undefined },
  ])("$version -> $expected", (input) => {
    expect(versionChannel(input.version)).toBe(input.expected)
  })
})
