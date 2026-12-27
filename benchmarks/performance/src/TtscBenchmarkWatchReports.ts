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
  /** Arrival of the open rebuild marker in ms, absent between builds. */
  private started?: number;
  /** Start and end marker arrivals in ms, collected only during a wave. */
  private wave?: { start: number | undefined; end: number }[];
  /** Outcome of the last complete marker. Unset before the first build. */
  private failed: boolean | undefined;
  /** Last 3,000 characters of a failed first report, otherwise absent. */
  private firstFailure?: string;

  /** Read the last complete marker after stdout drains, or undefined before one. */
  public get lastBuildFailed(): boolean | undefined {
    return this.failed;
  }

  /** Consume one chunk. A marker can straddle chunks or follow another one. */
  public receive(chunk: string, at: number): void {
    const lines = (this.partial + chunk).split("\n");
    this.partial = lines.pop()!;
    for (const raw of lines) {
      const line = stripVTControlCharacters(raw);
      this.lines.push(line);
      if (line.startsWith("[ttsc] rebuilding at ")) this.started = at;
      const marker = /^\[ttsc\] watch build (complete|failed)\r?$/.exec(line);
      if (marker === null) continue;
      this.wave?.push({ start: this.started, end: at });
      this.started = undefined;
      this.failed = marker[1] === "failed";
      this.output = this.lines.join("\n");
      this.lines = [];
      if (++this.count === 1) {
        // Another marker in this chunk can replace the report before the
        // launch timer reads it (#3456).
        this.first = at;
        this.firstFailure = this.cleanBuildFailure();
      }
      this.last = at;
      for (const key of this.probes())
        if (!this.seen.has(key)) this.seen.set(key, at);
    }
  }

  /** Record only the builds of the coming edits or repair. */
  public beginWave(): void {
    this.seen.clear();
    this.wave = [];
  }

  /** Format marker offsets after settlement, outside the measured interval. */
  public endWave(from: number): string {
    const wave = this.wave;
    if (!wave?.length) throw new Error("No builds in watch wave.");
    this.wave = undefined;
    const offsets = wave.map(({ start, end }) => {
      const first = start === undefined ? "?" : (start - from).toFixed(1);
      return `${first}..${(end - from).toFixed(1)}`;
    });
    const unit = wave.length === 1 ? "build" : "builds";
    return `${wave.length} ${unit} [${offsets.join(", ")}] ms`;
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
    if (this.count !== builds || this.started !== undefined || opening)
      return "renew";
    return "idle";
  }

  /** Require the report timed by `first` to have succeeded without errors. */
  public verifyFirst(): void {
    if (this.count === 0 || this.firstFailure !== undefined)
      throw new Error(`First build was not clean\n${this.firstFailure ?? ""}`);
  }

  /** Require the final revision of each file in the same completed build. */
  public verify(expected: readonly string[]): void {
    if (expected.length === 0) {
      const failure = this.cleanBuildFailure();
      if (failure !== undefined)
        throw new Error(`Expected a clean build\n${failure}`);
      return;
    }
    const actual = this.probes();
    if (
      this.failed !== true ||
      actual.size !== expected.length ||
      expected.some((key) => !actual.has(key)) ||
      (this.output.match(/\berror TS\d+\b/g) ?? []).length !== expected.length
    )
      throw new Error(
        `Expected ${expected.length} final edits, saw ${actual.size}\n` +
          this.output.slice(-3000),
      );
  }

  /** A clean build requires both a success marker and no error diagnostics. */
  private cleanBuildFailure(): string | undefined {
    return this.failed === false && !/\berror TS\d+\b/.test(this.output)
      ? undefined
      : this.output.slice(-3000);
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
