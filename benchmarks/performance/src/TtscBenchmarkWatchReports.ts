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

  /** Incomplete stdout line, initially empty. */
  private partial = "";
  /** Complete lines of the current report, excluding earlier builds. */
  private lines: string[] = [];
  /** A rebuild started after the latest marker. Initially false. */
  private started = false;
  /** Outcome of the last complete marker. Unset before the first build. */
  private failed: boolean | undefined;

  /** Consume one chunk. A marker can straddle chunks or follow another one. */
  public receive(chunk: string, at: number): void {
    const lines = (this.partial + chunk).split("\n");
    this.partial = lines.pop()!;
    for (const raw of lines) {
      const line = stripVTControlCharacters(raw);
      this.lines.push(line);
      if (line.startsWith("[ttsc] rebuilding at ")) this.started = true;
      const marker = /^\[ttsc\] watch build (complete|failed)\r?$/.exec(line);
      if (marker === null) continue;
      this.started = false;
      this.failed = marker[1] === "failed";
      this.output = this.lines.join("\n");
      this.lines = [];
      if (++this.count === 1) this.first = at;
      this.last = at;
      for (const key of this.probes())
        if (!this.seen.has(key)) this.seen.set(key, at);
    }
  }

  /**
   * An IPC receipt can precede its stdout or be overtaken by another build. The
   * minimum is the marker count when this request was sent.
   */
  public settlement(
    builds: unknown,
    minimum: number,
  ): "pending" | "idle" | "renew" {
    if (
      typeof builds !== "number" ||
      !Number.isSafeInteger(builds) ||
      builds < minimum
    )
      throw new Error("Invalid settled watch build count.");
    if (this.count < builds) return "pending";
    const start = "[ttsc] rebuilding at ";
    const opening =
      this.partial.length !== 0 &&
      (start.startsWith(this.partial) || this.partial.startsWith(start));
    if (this.count !== builds || this.started || opening) return "renew";
    return "idle";
  }

  /** Require the final revision of each file in the same completed build. */
  public verify(expected: readonly string[]): void {
    const actual = this.probes();
    const expectFailure = expected.length > 0;
    if (
      this.failed !== expectFailure ||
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
