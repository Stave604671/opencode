import { expect, test } from "bun:test"
import { createNotificationCoordinator } from "./coordinator"

test("speaks a reach-out while the window has focus and keeps other notices quiet", async () => {
  // The coordinator reads the DOM directly; bun has a `window` but no document to go with it, so
  // stand in the three members it touches. Locks and localStorage stay undefined, which is the
  // path a window without a focus manager takes.
  const globals = globalThis as { document?: unknown }
  const previous = globals.document
  globals.document = {
    hasFocus: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  try {
    const coordinator = createNotificationCoordinator()
    const ran: string[] = []

    await coordinator.system("event-1", () => void ran.push("reach-out"), { always: true })
    await coordinator.system("event-2", () => void ran.push("completion"))

    expect(ran).toEqual(["reach-out"])
  } finally {
    globals.document = previous
  }
})
