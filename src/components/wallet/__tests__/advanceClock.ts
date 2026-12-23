import { vi } from "vitest";
import { act } from "@testing-library/react";
// @ts-expect-error react-dom's own scheduler; it ships without type declarations.
import { unstable_LowPriority, unstable_scheduleCallback } from "scheduler";

/**
 * Moves the faked clock, but only after React has run everything it had
 * already queued.
 *
 * `findBy*` resolves when the text is in the DOM. The effects of that same
 * render — `setInterval` among them — run later, from React's scheduler. On a
 * loaded machine a test could move the clock in between: the interval did not
 * exist yet, the tick was lost, and the test read one call where it expected
 * two. A low-priority task runs after every normal one queued before it, and
 * effects are normal.
 *
 * This has to be the copy of `scheduler` that react-dom uses. If an update ever
 * installs two, the wait is on the wrong queue and `advanceClock.test.tsx` fails.
 */
export async function advanceClock(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    unstable_scheduleCallback(unstable_LowPriority, () => resolve());
  });
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}
