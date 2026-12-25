import { stripVTControlCharacters } from "node:util";

/** Frames watch stdout independently of the IPC settlement pipe. */
export class TtscBenchmarkWatchReports {
  /** Number of complete stdout reports received since launch. */
  public count = 0;
  /** Arrival of the first marker in monotonic milliseconds. */
  public first = 0;
  /** Arrival of the latest marker in monotonic milliseconds. */
  public last = 0;
  /** Diagnostics and marker of the last complete build only. */
  public output = "";
  /** First report time per numbered edit in the current wave, in ms. */
  public readonly seen = new Map<string, number>();

  private partial = "";
  private lines: string[] = [];

  /** Consume one chunk. A marker can straddle chunks or follow another one. */
  public receive(chunk: string, at: number): void {
    const lines = (this.partial + chunk).split("\n");
    this.partial = lines.pop()!;
    for (const raw of lines) {
      const line = stripVTControlCharacters(raw);
      this.lines.push(line);
      if (!/\[ttsc\] watch build (complete|failed)\r?$/.test(line)) continue;
      this.output = this.lines.join("\n");
      this.lines = [];
      if (++this.count === 1) this.first = at;
      this.last = at;
      for (const key of this.probes())
        if (!this.seen.has(key)) this.seen.set(key, at);
    }
  }

  /** The IPC receipt may precede the stdout it counts. */
  public drained(builds: number | undefined): boolean {
    return builds !== undefined && this.count >= builds;
  }

  /** Require the final revision of each file in the same completed build. */
  public verify(expected: readonly string[]): void {
    const actual = this.probes();
    const failed = this.output.includes("[ttsc] watch build failed");
    if (
      failed !== (expected.length > 0) ||
      actual.size !== expected.length ||
      expected.some((key) => !actual.has(key)) ||
      (this.output.match(/\berror TS\d+\b/g) ?? []).length !== expected.length
    )
      throw new Error(
        `Expected ${expected.length} final edits, saw ${actual.size}\n` +
          this.output.slice(-3000),
      );
  }

  /** Each literal identifies a file and its revision. */
  private probes(): Set<string> {
    const keys = new Set<string>();
    for (const line of this.output.split("\n")) {
      const match = /\berror TS2322\b.*?(ttsc-burst-\d+-\d+)\b/.exec(line);
      if (match) keys.add(match[1]!);
    }
    return keys;
  }
}
