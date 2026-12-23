// @vitest-environment happy-dom
import { useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { advanceClock } from "./advanceClock";

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let before: boolean | undefined;
let root: Root | undefined;

beforeEach(() => {
  before = actEnv.IS_REACT_ACT_ENVIRONMENT;
  // `act` would flush the effect by itself and hide the gap this test is about.
  actEnv.IS_REACT_ACT_ENVIRONMENT = false;
  // Only the interval: React's scheduler keeps its real timers.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(() => {
  root?.unmount();
  root = undefined;
  vi.useRealTimers();
  actEnv.IS_REACT_ACT_ENVIRONMENT = before;
});

/**
 * Without the wait in `advanceClock` the clock moves before React has set the
 * interval, and the tick is lost. On an idle machine the staking tests pass
 * either way, so they cannot hold that line; here the render is still queued
 * when the clock is asked to move, on every machine.
 */
it("moves the clock only after an effect React had queued has set its interval", async () => {
  const tick = vi.fn();
  function Ticker() {
    useEffect(() => {
      const id = setInterval(tick, 1_000);
      return () => clearInterval(id);
    }, []);
    return null;
  }
  root = createRoot(document.createElement("div"));
  root.render(<Ticker />);
  await advanceClock(1_000);
  expect(tick).toHaveBeenCalledTimes(1);
});
