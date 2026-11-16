import { app } from "electron"
import { readFile } from "node:fs/promises"
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { CHANNEL } from "../constants"
import { BackgroundServiceState } from "./background-service-state"
import { cleanStages } from "./cli-stages"
import { keptStages, registrationCandidates, serviceFile, serviceVersion, shouldRetryEnsure } from "./cli-version"
import { DesktopCli } from "./desktop-cli"
import { SidecarCredentials } from "./sidecar-credentials"
import { sidecarProbe } from "./sidecar-probe"

export * as BackgroundService from "./background-service"

const RegisteredService = Schema.Struct({ version: Schema.optional(Schema.String) })

export interface Interface {
  readonly connection: Effect.Effect<SidecarCredentials.Data>
  readonly reconnect: Effect.Effect<SidecarCredentials.Data>
}

export class Service extends Context.Service<Service, Interface>()("opencode/desktop/BackgroundService") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | DesktopCli.Service>()

    return Service.of(
      yield* BackgroundServiceState.make({
        initial: connect("initial").pipe(Effect.provide(context)),
        reconnect: connect("reconnect").pipe(Effect.provide(context), Effect.orDie),
      }),
    )
  }),
)

const connect = Effect.fn("BackgroundService.connect")(function* (mode: "initial" | "reconnect") {
  yield* Effect.logInfo("starting v2 background service")
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const desktopCli = yield* DesktopCli.Service
  const runFork = Effect.runForkWith(yield* Effect.context<FileSystem.FileSystem | Path.Path>())
  const isolated = app.isPackaged
    ? CHANNEL === "gift"
    : process.env.OPENCODE_DESKTOP_ISOLATED_SERVER === "1"
  const cli = yield* desktopCli.resolve
  const version = serviceVersion({ channel: CHANNEL, isolated, mode, version: cli.version })

  if (isolated) process.env.XDG_STATE_HOME = app.getPath("userData")
  const client = yield* Effect.promise(() => import("@opencode/client/service"))

  // An isolated channel owns one state directory and one service, so the directory itself says which registration is
  // live. The version-derived name is wrong whenever the bundled CLI reports a dev version but writes the released
  // channel's `service.json`; reading the directory keeps such a service adoptable instead of spawning against its port.
  const stateHome = process.env.XDG_STATE_HOME ?? path.join(app.getPath("home"), ".local", "state")
  const preferred = serviceFile({
    version: cli.version,
    server: process.env.OPENCODE_DESKTOP_SERVER_CHANNEL,
    stateHome,
  })
  // An isolated channel writes only its own registration, so a different file in this directory that answers with
  // another version belongs to a service an older channel left behind. `ensure()` would replace it, delete that file
  // and then keep watching the name it just deleted while the new service registers under `preferred` — the timeout
  // this whole function used to hit after a reinstall changed the bundled CLI's channel. Retire it here instead and
  // let this launch run under its own name. A file that answers with our version stays adoptable, because a released
  // CLI reporting a dev version still writes `service.json`.
  const directory = path.join(stateHome, "opencode")
  const picked = isolated
    ? yield* Effect.promise(() => pickRegistration(registrationCandidates(directory, preferred)))
    : undefined
  const retire =
    picked !== undefined && preferred !== undefined && picked.file !== preferred && picked.version !== cli.version
  if (retire)
    yield* Effect.tryPromise(() => client.Service.stop({ file: picked.file!, pty: "clear" })).pipe(Effect.ignore)
  const file = isolated ? (retire ? preferred : (picked?.file ?? preferred)) : preferred

  const ensure = (required = version) =>
    client.Service.ensure({
      file,
      version: required,
      // A fixed port makes a second contender fail to bind and back off; port 0 never collides, so two
      // services could boot against the same database.
      command: [
        ...cli.command,
        "serve",
        "--service",
        ...(isolated ? ["--hostname", "0.0.0.0", "--port", String(0x0c0c)] : []),
      ],
      onStart: (reason, previousVersion) =>
        runFork(Effect.logInfo("v2 CLI background service starting", { reason, previousVersion })),
    })

  const runEnsure = () =>
    ensure().catch((error) => {
      if (!shouldRetryEnsure(version === cli.version, error instanceof Error ? error.message : String(error)))
        throw error

      return ensure(cli.version)
    })

  // A compatible service the entry module already found is adopted at once; ensure() still runs
  // afterwards for its side effects (terminal handoff completion), off the renderer's path.
  const early = mode === "initial" && !isolated ? yield* Effect.promise(sidecarProbe) : undefined

  if (early) yield* Effect.sync(() => void runEnsure().catch(() => undefined))
  const service = early ?? (yield* Effect.tryPromise(runEnsure))

  if (service.auth?.type !== "basic") throw new Error("V2 CLI background service did not provide authentication")
  const url = new URL(service.url)

  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1"

  const runningVersion = yield* fs.readFileString(file ?? client.fallback()).pipe(
    Effect.map(
      (text) =>
        Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(RegisteredService))(text))?.version,
    ),
    Effect.orElseSucceed(() => undefined),
  )

  yield* Effect.logInfo("v2 CLI background service ready", {
    version,
    runningVersion,
    probed: !!early,
    ...endpoint(url.origin),
  })

  // Only packaged and isolated builds run a staged copy; any other binary sits in the source tree.
  // Keep both the bundled stage and any adopted server's stage so its executable stays on disk.
  if (mode === "initial" && (app.isPackaged || isolated) && cli.binary && runningVersion)
    runFork(
      cleanStages(cli.binary, { keep: keptStages(cli.version, runningVersion) }).pipe(
        Effect.catch((error) => Effect.logError("failed to clean staged v2 CLIs", { error })),
      ),
    )

  const ready = { url: url.origin, password: service.auth.password } satisfies SidecarCredentials.Data
  SidecarCredentials.set(ready)

  return ready
})

function endpoint(url: string | undefined) {
  if (!url || !URL.canParse(url)) return {}
  const parsed = new URL(url)

  return { url, hostname: parsed.hostname, port: parsed.port }
}

/**
 * The registration whose own service answers, or the first candidate.
 *
 * A PID probe cannot stand in for this: on Windows a service started in another session answers its health endpoint
 * while `process.kill(pid, 0)` fails, which read as "dead" and sent `ensure()` after a service that was already up.
 * Falling back to the first candidate keeps the name the CLI is most likely to write — the one already on disk, or the
 * version-derived name on a first launch — so a spawned service is found when it registers.
 *
 * The answering registration's own version comes back with it: only the caller knows which build it runs, and an
 * answer alone cannot say whether that service belongs to this build or to a channel that left it behind.
 */
async function pickRegistration(files: readonly string[]): Promise<{ file: string; version?: string }> {
  for (const file of files) {
    const version = await answering(file)
    if (version !== false) return { file, version: version === "" ? undefined : version }
  }
  return { file: files[0]! }
}

/** The version the registration names when its own service answers, `""` when it answers without one, else `false`. */
async function answering(file: string) {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"))
    if (typeof value !== "object" || value === null) return false
    const { pid, url, password, version } = value as {
      pid?: unknown
      url?: unknown
      password?: unknown
      version?: unknown
    }
    if (typeof pid !== "number" || typeof url !== "string") return false

    const target = new URL(url)
    if (target.hostname === "0.0.0.0") target.hostname = "127.0.0.1"
    else if (target.hostname === "::" || target.hostname === "[::]") target.hostname = "[::1]"

    const response = await fetch(new URL("/api/info", target), {
      headers:
        typeof password === "string"
          ? { authorization: "Basic " + Buffer.from(`opencode:${password}`).toString("base64") }
          : undefined,
      signal: AbortSignal.timeout(500),
    })
    if (!response.ok) return false
    const info = (await response.json()) as { pid?: unknown }
    if (info.pid !== pid) return false
    return typeof version === "string" ? version : ""
  } catch {
    return false
  }
}
