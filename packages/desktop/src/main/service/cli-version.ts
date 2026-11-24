import { readdirSync } from "node:fs"
import path from "node:path"

export function parseCliVersion(output: string) {
  const marker = output.lastIndexOf(" v")
  const version = marker === -1 ? output : output.slice(marker + 2)

  if (!version) throw new Error("V2 CLI did not provide a version")

  return version
}

export function serviceVersion(input: {
  readonly channel: "local" | "dev" | "beta" | "prod" | "gift"
  readonly isolated?: boolean
  readonly mode: "initial" | "reconnect"
  readonly version: string
}) {
  if (input.mode === "reconnect") return undefined

  // A beta update keeps the running server, so its sessions survive, but only a released build's: a dev build left in
  // the shared registration by an older CLI is replaced.
  if (input.channel === "beta" && !input.isolated) return releasedBuild

  return input.version
}

/** The channels that share one released registration, port and database. */
const SHARED_CHANNELS = new Set(["latest", "beta", "next"])

/**
 * Whether a server version comes from a released build (stable, beta, next) rather than a dev build.
 *
 * Only `dev` is excluded: it is the channel that repeats for every merge, while beta keeps whichever released server it
 * finds in the shared registration.
 */
export function releasedBuild(version: string) {
  return versionChannel(version) !== "dev"
}

/**
 * The channel a preview version names, or undefined for a released version.
 *
 * The CLI names both its version and its registration after its build channel, so the version is the only thing the
 * desktop needs to predict the file a bundled CLI will write. Preview versions end in their build number, as
 * `<base>-<channel>-<build>` (`2.2.0-gift-202611240629`), which is also how builds before they carried the base version
 * looked (`0.0.0-gift-202611151758`). The channel is greedy so a name that ends in a number keeps it.
 */
function versionChannel(version: string) {
  return /^\d+\.\d+\.\d+-(.+)-(\d+(?:\.\d+)?)$/.exec(version)?.[1]
}

/**
 * The registration file the CLI writes, or undefined for the shared `service.json` of the released channels. Follows
 * the CLI itself rather than the app's channel, because a source build can run any CLI: `service-<channel>.json` for a
 * channel build, `service.json` for a released one. Matches the CLI's `ServiceConfig.filename`.
 *
 * A channel build is not only `dev`: gift and every other preview channel name their registration after themselves
 * too. Deriving that from the version keeps such a build on its own file instead of the `service.json` a released
 * channel owns — a replace that deleted `service.json` while the new service registered as `service-gift.json` left
 * `ensure()` watching a name nothing would ever write again.
 */
export function serviceFile(input: {
  /** The CLI's version. */
  readonly version: string
  /** `OPENCODE_DESKTOP_SERVER_CHANNEL`: `local` for a CLI built from this checkout. */
  readonly server?: string
  readonly stateHome: string
}) {
  if (input.server === "local") return path.join(input.stateHome, "opencode", "service-local.json")

  const channel = versionChannel(input.version)
  if (channel !== undefined && !SHARED_CHANNELS.has(channel))
    return path.join(input.stateHome, "opencode", `service-${channel}.json`)

  if (!releasedBuild(input.version)) return path.join(input.stateHome, "opencode", "service-dev.json")

  return undefined
}

// An ensure that accepted more than the bundled version retries pinned to it, replacing the failed server. Retrying on
// timeout can also replace a server stuck in a migration longer than 120 s, which is accepted.
export function shouldRetryEnsure(pinned: boolean, message: string) {
  if (pinned) return false

  return (
    message === "Background service failed to start" ||
    message === "Timed out waiting for the background service to start"
  )
}

/**
 * The registration files an isolated channel may have to read, most likely first.
 *
 * The CLI names its registration after its build channel — `service.json` for the released channels,
 * `service-<channel>.json` otherwise — while `serviceFile` infers the name from the version string. A bundled CLI that
 * reports a `dev` version but carries a released channel therefore writes `service.json` where the version guess looks
 * for `service-dev.json`. Every `ensure()` then saw no registration, spawned contender after contender against the
 * fixed port the healthy service already held, and timed out after two minutes.
 *
 * An isolated channel owns one state directory, so the directory itself is the authority: every `service*.json` in
 * it belongs to the service this app runs. The caller picks the one that answers; `preferred` stays last so a first
 * launch, with nothing registered yet, still starts a service under the name the version implies.
 */
export function registrationCandidates(directory: string, preferred = path.join(directory, "service.json")) {
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch {
    return [preferred]
  }

  const found = names
    .filter((name) => name === "service.json" || /^service-[^/\\]+\.json$/.test(name))
    .map((name) => path.join(directory, name))

  return found.includes(preferred) ? found : [...found, preferred]
}

export function stageName(version: string, arch = process.arch) {
  return `${version}-${arch}`.replace(/[^a-zA-Z0-9._-]/g, "-")
}

export function keptStages(bundledVersion: string, runningVersion?: string, arch = process.arch) {
  const stages = [stageName(bundledVersion, arch)]

  if (runningVersion && runningVersion !== bundledVersion) stages.push(stageName(runningVersion, arch))

  return stages
}
