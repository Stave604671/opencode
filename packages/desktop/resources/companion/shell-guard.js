/**
 * Decides whether a shell command would delete, format, or shut something down.
 *
 * Matching the bare program names is not enough. `\bformat\b` also matches `git log --format=%h`, `\bdel\b` matches a
 * path like `model.del`, and `\brm\b` matches `docker run --rm`, so a guard built from word boundaries alone rejects
 * everyday read-only commands. A delete or format program therefore only counts where a command can actually begin:
 *
 *   - at the start of the text, after a shell separator, or inside a quoted or `$( )` wrapper;
 *   - after any wrapper programs that run another command (`sudo`, `xargs`, ...);
 *   - followed by switches and at least one thing to act on, so a flag such as `--rm` never reads as `rm`.
 *
 * `git` verbs that remove or rewrite working files are matched separately, because there the program is `git` and the
 * verb carries the damage. A dry run is exempt: `git clean -n` reports what it would remove and removes nothing.
 */

const DELETE_OR_FORMAT =
  "rm|rmdir|del|erase|rd|unlink|shred|format|diskpart|mkfs|fdisk|bcdedit|shutdown|restart-computer|stop-computer|remove-item|clear-content"

/** Where a command can begin: the start of the text, after a separator, or just inside a quoted wrapper. */
const COMMAND_START = String.raw`(?:^|[|;&\n("']|\$\()\s*`

/** Programs that run another command, which would otherwise hide the real one right after them. */
const WRAPPER = String.raw`(?:(?:sudo|env|command|nohup|time|busybox)\s+)*`

/** Switches up to the first operand: `-rf`, `--recursive`, `-s /q`. */
const SWITCHES = String.raw`(?:\s+-{1,2}[^\s|;&]+)*`

/** What the command acts on. `mkfs.ext4` carries its variant in the program name, so it is allowed for as a suffix. */
const OPERANDS = String.raw`(?:\s+[^\s|;&<>]+)+`

const INVOKED = new RegExp(
  `${COMMAND_START}${WRAPPER}(?:${DELETE_OR_FORMAT})(?:\\.\\w+)?${SWITCHES}${OPERANDS}`,
  "i",
)

/** `find ... | xargs rm` builds its operands at run time, so it has none of its own to match. */
const XARGS = new RegExp(String.raw`\bxargs\b[^\n]*?\b(?:${DELETE_OR_FORMAT})\b`, "i")

/** `git rm`, `git clean`, and `git reset --hard` change the working tree through a verb rather than a program. */
const GIT =
  /\bgit\s+(?:-C\s+\S+\s+)?(?:rm\b|clean\b(?![^\n]*\s(?:-[a-zA-Z]*n[a-zA-Z]*|--dry-run)\b)|reset\s+--hard\b)/i

const FIND = /\bfind\b[^\n]*(?:-delete\b|-exec\s+(?:rm|rmdir)\b)/i

const TRUNCATE = /\btruncate\s+(?:-[a-z]*\s+)*-s\s*0\b/i

/**
 * Whether the command deletes, formats, or shuts something down.
 *
 * @param {string} command the shell command text
 * @returns {boolean} true when the command should not run
 */
export function isDestructive(command) {
  return INVOKED.test(command) || XARGS.test(command) || GIT.test(command) || FIND.test(command) || TRUNCATE.test(command)
}
