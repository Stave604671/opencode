/**
 * The version a preview build reports: the released version it was built from, its channel, and its build number, for
 * example `2.2.0-gift-202611240629`.
 *
 * OpenCode's hosted endpoints reject clients below 1.18.0 and read a `0.0.0-*` version as one of them, so a preview
 * build has to lead with the real base version. The build number always comes last, which is what lets a version be
 * read back into its channel without knowing whether the channel's own name ends in a number.
 *
 * The channel keeps every character the build scripts already allow in one, so the version still names the same
 * registration file and database as `OPENCODE_CHANNEL`.
 */
export function previewVersion(base: string | undefined, channel: string, build: string) {
  if (!base || !/^\d+\.\d+\.\d+$/.test(base))
    throw new Error(`package.json version must be major.minor.patch to derive a ${channel} build version, got ${base}`)
  return `${base}-${channel.replace(/[^a-zA-Z0-9._-]/g, "-")}-${build}`
}

/**
 * The build channel a preview version names, or undefined for a released version.
 *
 * Preview versions end in their build number, as `<base>-<channel>-<build>`, which is also how a version looked before
 * it carried the base version (`0.0.0-gift-202611151758`). The channel is greedy so a name that ends in a number keeps
 * it (`2.2.0-fix-2-123` is channel `fix-2`).
 */
export function versionChannel(version: string) {
  return /^\d+\.\d+\.\d+-(.+)-(\d+(?:\.\d+)?)$/.exec(version)?.[1]
}
