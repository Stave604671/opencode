import { describe, expect, test } from "bun:test"
import { isDestructive } from "./shell-guard.js"

describe("isDestructive", () => {
  // A guard keyed on bare program names rejects everyday read-only commands: `--format` in a git log, a `model.del`
  // path, `docker run --rm`. Each of these was blocked before the guard read the command's structure.
  test.each([
    ["git log --oneline with a --format continuation", 'git log --oneline -6 -- src/x.py; git log -1 --format="%h %ad %s" -L 65,80:src/x.py 2>&1 | Select-Object -First 30'],
    ["git log --pretty=format", "git log --pretty=format:%h -3"],
    ["docker ps --format", 'docker ps --format "{{.Names}}"'],
    ["npm run format", "npm run format"],
    ["npm run format:check", "npm run format:check"],
    ["prettier --format", "npx prettier --write . --format json"],
    ["docker run --rm", "docker run --rm -v $PWD:/w alpine ls"],
    ["a .del path", "cat model.del"],
    ["grep for del", 'grep -rn "del" src/'],
    ["git clean -n", "git clean -n"],
    ["git clean -nd", "git clean -nd"],
    ["git clean -fdn", "git clean -fdn"],
    ["git clean --dry-run", "git clean --dry-run -d"],
    ["git reset --soft", "git reset --soft HEAD~1"],
    ["PowerShell Format-Table", "Get-Process | Format-Table Name,CPU"],
    ["rm inside a path", "cat src/rm/handler.ts"],
    ["rimraf is a different program", "npx rimraf build"],
    ["gradle clean", "./gradlew clean build"],
  ])("allows %s", (_, command) => {
    expect(isDestructive(command)).toBe(false)
  })

  // The programs that actually delete or format still count, wherever a command can start.
  test.each([
    ["rm -rf", "rm -rf build"],
    ["rm with one operand", "rm build/output.js"],
    ["windows del", "del /q *.tmp"],
    ["windows rd", "rd /s /q build"],
    ["erase", "erase C:\\temp\\x.log"],
    ["format a drive", "format D: /fs:ntfs /q"],
    ["mkfs variant", "mkfs.ext4 /dev/sdb1"],
    ["diskpart", "diskpart /s script.txt"],
    ["shutdown", "shutdown /s /t 0"],
    ["Remove-Item", "Remove-Item -Recurse -Force node_modules"],
    ["sudo rm", "sudo rm -rf /var/log"],
    ["a quoted wrapper", 'sh -c "rm -rf /tmp/x"'],
    ["after a separator", "cd src; rm -rf build"],
    ["after &&", "true && rm -rf build"],
    ["on a later line", "echo hi\nrm -rf build"],
    ["xargs rm", 'find . -name "*.log" | xargs rm'],
    ["git rm", "git rm file.txt"],
    ["git clean -fdx", "git clean -fdx"],
    ["git -C clean", "git -C repo clean -fd"],
    ["git reset --hard", "git reset --hard origin/dev"],
    ["find -delete", 'find . -name "*.tmp" -delete'],
    ["find -exec rm", 'find . -name "*.tmp" -exec rm {} \\;'],
    ["truncate to zero", "truncate -s 0 app.log"],
  ])("blocks %s", (_, command) => {
    expect(isDestructive(command)).toBe(true)
  })
})
