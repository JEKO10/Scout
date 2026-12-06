// Day 55: live status for one running task, as plain logic (no React, no
// fetch of its own) so it can be tested. One check at a time; slower while
// the tab is hidden; backs off after a failed check and keeps going (a
// failed check never retries the task itself: it only reads); stops on a
// final status, when the task can't be read any more, when stopped, or
// after `maxMs`. It never starts, retries or changes a task.

export type PollStatus = { terminal: boolean } | null;

export type PollOptions = {
  /** One read of the task's status; null: not found (gone or not the user's) */
  check: (signal: AbortSignal) => Promise<PollStatus>;
  /** The task reached a final status: the page shows the stored result */
  onTerminal: () => void;
  /** Checks are failing (true) or working again (false) */
  onTrouble?: (failing: boolean) => void;
  /** Gave up (not found, or polled for `maxMs`): the page can say "refresh to check" */
  onGiveUp?: (reason: "missing" | "timeout") => void;
  isHidden?: () => boolean;
  intervalMs: number;
  hiddenIntervalMs: number;
  maxMs: number;
  maxBackoffMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export function startTaskPoll(options: PollOptions): () => void {
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const started = now();
  let stopped = false;
  let timer: unknown = null;
  let inFlight: AbortController | null = null;
  let failures = 0;

  const stop = () => {
    stopped = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
    inFlight?.abort();
    inFlight = null;
  };

  const schedule = () => {
    if (stopped) return;
    const base = options.isHidden?.() ? options.hiddenIntervalMs : options.intervalMs;
    const delay = failures ? Math.min(base * 2 ** failures, options.maxBackoffMs ?? 30_000) : base;
    timer = setTimer(tick, delay);
  };

  async function tick() {
    timer = null;
    if (stopped) return;
    if (now() - started >= options.maxMs) {
      stop();
      options.onGiveUp?.("timeout");
      return;
    }
    // Hidden tab: no request, just look again later
    if (options.isHidden?.()) return schedule();
    if (inFlight) return schedule();
    const controller = new AbortController();
    inFlight = controller;
    let status: PollStatus;
    try {
      status = await options.check(controller.signal);
    } catch {
      if (inFlight === controller) inFlight = null;
      if (stopped) return;
      failures += 1;
      if (failures === 1) options.onTrouble?.(true);
      return schedule();
    }
    if (inFlight === controller) inFlight = null;
    if (stopped) return;
    if (failures) options.onTrouble?.(false);
    failures = 0;
    if (status === null) {
      stop();
      options.onGiveUp?.("missing");
      return;
    }
    if (status.terminal) {
      stop();
      options.onTerminal();
      return;
    }
    schedule();
  }

  schedule();
  return stop;
}
