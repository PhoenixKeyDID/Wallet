/** How long an approve button must have been on screen before a click on it counts. */
export const DECISION_SETTLE_MS = 600;

/** The least time between two connections to the worker, so a worker that cannot start is not asked in a loop. */
export const RECONNECT_MIN_MS = 1_000;
