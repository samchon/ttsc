/**
 * Timers that run only when a case advances them, for the `later` operation of
 * a watch bridge or a broker drain. `advance` runs every callback due within
 * the span in order of its time, those scheduled by an earlier callback
 * included.
 */
export function createScriptedTimers(): {
  advance(milliseconds: number): void;
  later(callback: () => void, delay: number): { cancel(): void };
} {
  const pending = new Set<{ at: number; callback: () => void }>();
  let now = 0;
  return {
    advance(milliseconds) {
      const end = now + milliseconds;
      for (;;) {
        let next: { at: number; callback: () => void } | undefined;
        for (const timer of pending)
          if (timer.at <= end && (next === undefined || timer.at < next.at))
            next = timer;
        if (next === undefined) break;
        pending.delete(next);
        now = next.at;
        next.callback();
      }
      now = end;
    },
    later(callback, delay) {
      const timer = { at: now + delay, callback };
      pending.add(timer);
      return { cancel: () => void pending.delete(timer) };
    },
  };
}
