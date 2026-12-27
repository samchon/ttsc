import { setTimeout as sleep } from "node:timers/promises";

/** The same file populations and write schedule for both versions. */
export namespace TtscBenchmarkWatchBurst {
  /** One group of writes with no waits for the compiler between them. */
  export interface IWave {
    /** Distinct files, starting at the first sorted path. */
    files: number;
    /** Milliseconds between scheduled writes, zero for a burst. */
    interval: number;
    /** Number of consecutive passes over the files. */
    passes: number;
  }

  /** Escalate after the single-file edit through repeated full rewrites. */
  export function plan(total: number): IWave[] {
    if (total < 10) throw new Error("Watch fixture needs at least ten files");
    const waves = [{ files: 10, interval: 250, passes: 1 }];
    if (total > 100) waves.push({ files: 100, interval: 0, passes: 1 });
    waves.push({ files: total, interval: 0, passes: 1 });
    waves.push({ files: total, interval: 0, passes: 3 });
    return waves;
  }

  /**
   * Schedule against the first write. Time spent writing or processing output
   * does not add another full interval. Return the start of each final write.
   */
  export async function send(
    wave: IWave,
    write: (file: number, pass: number) => void,
    now: () => number = () => performance.now(),
    pause: (ms: number) => Promise<void> = sleep,
  ): Promise<number[]> {
    const times: number[] = [];
    const start = now();
    for (let pass = 0; pass < wave.passes; ++pass)
      for (let file = 0; file < wave.files; ++file) {
        if (wave.interval) {
          const due = start + (pass * wave.files + file) * wave.interval;
          let remaining = due - now();
          while (remaining > 0) {
            await pause(Math.ceil(remaining));
            remaining = due - now();
          }
        }
        times[file] = now();
        write(file, pass);
      }
    return times;
  }
}
