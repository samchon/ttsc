import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkPerformanceReleaseInstallation } from "./TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TtscBenchmarkPerformanceReleaseTree } from "./TtscBenchmarkPerformanceReleaseTree.ts";
import { TtscBenchmarkWatchBurst } from "./TtscBenchmarkWatchBurst.ts";
import { TtscBenchmarkWatchReports } from "./TtscBenchmarkWatchReports.ts";
import type { ITtscBenchmarkPerformanceRelease } from "./structures/ITtscBenchmarkPerformanceRelease.ts";

/** One `ttsc --watch --noEmit` session over a project. */
export class TtscBenchmarkPerformanceReleaseWatch {
  /** Process identifier of the launcher, zero when fork failed. */
  public readonly pid: number;

  /** Monotonic milliseconds immediately before launching the watch. */
  private readonly started: number;
  /** Launcher owned from fork through close. */
  private readonly child: ChildProcess;
  /** Process result once the launcher and its output pipes have closed. */
  private readonly closed: Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>;
  /** First launcher, watch or IPC failure, absent on a healthy turn. */
  private failure?: Error;
  /** Stdout reports, initially empty. */
  private readonly reports = new TtscBenchmarkWatchReports();
  /** Outstanding settlement requests, empty between calls. */
  private readonly settled = new Map<string, { builds?: unknown }>();
  /** Accept a stop receipt only between the request and launcher close. */
  private stopping?: { status?: unknown };
  /** Working directory of the copied project. */
  private readonly directory: string;
  /** Source text saved on first edit of each path, initially empty. */
  private readonly originals: Map<string, string> = new Map();
  /** Last 3,000 characters of stderr, initially empty. */
  private stderr = "";
  /** False until the launcher exits or closes after a failed start. */
  private ended: boolean = false;
  /** False while a descendant can still hold a pipe after exit. */
  private drained = false;
  /** Numbered edits issued in this session, initially zero. */
  private edits: number = 0;
  /** Settlement requests issued in this session, initially zero. */
  private settles: number = 0;

  /**
   * Starts the session.
   *
   * @param start Starts the launcher, by default Node's fork.
   * @param end Kills it with its descendants and tells whether it could.
   */
  public constructor(
    installation: Pick<
      TtscBenchmarkPerformanceReleaseInstallation,
      "environment" | "file" | "project"
    >,
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    private readonly kind: ITtscBenchmarkPerformanceRelease.Kind,
    start: typeof fork = fork,
    private readonly end: (child: ChildProcess) => boolean = (child) =>
      TtscBenchmarkPerformanceReleaseTree.end(child),
  ) {
    this.directory = installation.project(variant, kind);
    this.started = performance.now();
    this.child = start(
      installation.file(variant, "ttsc", "lib/launcher/ttsc.js"),
      ["--watch", "--preserveWatchOutput", "--noEmit", "-p", "tsconfig.json"],
      {
        cwd: this.directory,
        env: installation.environment(variant),
        // The harness runs through a loader that no user of ttsc has.
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
    // A refused fork can report its error without creating pipes (#3345).
    this.pid = this.child.pid ?? 0;
    const fail = (error: Error) => {
      this.failure ??= error;
    };
    this.child.on("error", fail);
    this.child.stdout?.on("error", fail);
    this.child.stderr?.on("error", fail);
    this.child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      this.reports.receive(chunk, performance.now());
    });
    // A failed refresh can still yield a clean build and stop receipt
    // (#3573). Check new lines and split prefixes before trimming stderr.
    const marker = "\n[ttsc] watch error on ";
    const limit = 3000;
    let prefix = "\n";
    this.child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      const text = prefix + chunk;
      const at = text.indexOf(marker);
      if (at >= 0 && !this.failure) {
        const message = text.slice(at + 1, at + 1 + limit);
        fail(new Error(message.split("\n", 1)[0]));
      }
      prefix = text.slice(1 - marker.length);
      this.stderr = (this.stderr + chunk).slice(-limit);
    });
    this.child.on(
      "message",
      (message: {
        id?: string;
        type?: string;
        builds?: unknown;
        status?: unknown;
      }) => {
        if (
          message?.type === "ttsc.watch.stopped" &&
          message.id === "stop" &&
          this.stopping
        ) {
          if ("status" in this.stopping)
            return fail(new Error("duplicate watch stop receipt"));
          this.stopping.status = message.status;
        }
        if (message?.type !== "ttsc.watch.settled" || !message.id) return;
        const receipt = this.settled.get(message.id);
        if (receipt === undefined) return;
        // A second count could shorten the drain of the first (#3345).
        if ("builds" in receipt)
          return fail(new Error("duplicate watch settlement receipt"));
        receipt.builds = message.builds;
      },
    );
    this.child.once("exit", () => {
      this.ended = true;
    });
    this.closed = new Promise((resolve) => {
      this.child.once("close", (code, signal) => {
        this.ended = true;
        this.drained = true;
        this.stopping = undefined;
        resolve({ code, signal });
      });
    });
  }

  /**
   * Time from the start of the process to its first report, in milliseconds.
   *
   * @param clean Whether the project must have no finding.
   */
  public async first(clean: boolean = true): Promise<number> {
    await this.until("first build", () => this.reports.count > 0);
    if (clean) this.reports.verifyFirst();
    return this.reports.first - this.started;
  }

  /**
   * Time from an edit of one source to its report, in milliseconds.
   *
   * @param change The edit; without one, the next numbered edit of the copied
   *   project.
   */
  public async edit(
    change: ITtscBenchmarkPerformanceRelease.IChange = {
      file: TtscBenchmarkPerformanceReleaseInstallation.EDITED,
      addition: TtscBenchmarkPerformanceReleaseInstallation.addition(
        ++this.edits,
      ),
      error: false,
    },
  ): Promise<number> {
    const target: string = path.join(this.directory, change.file);
    const original: string =
      this.originals.get(target) ?? fs.readFileSync(target, "utf8");
    this.originals.set(target, original);
    const count = this.reports.count;
    const from: number = performance.now();
    fs.writeFileSync(target, original + change.addition);
    await this.until("report of an edit", () => this.reports.count > count);
    // A write can be heard before it is complete, and then has two reports.
    await this.settle(0);
    if (this.kind !== "automovie") this.reports.verify([]);
    if (
      this.reports.output
        .split("\n")
        .some(
          (line) =>
            line.includes(path.basename(change.file)) &&
            line.includes("TS2322"),
        ) !== change.error
    )
      throw new Error(
        `${change.file} was reported ${change.error ? "without" : "with"} ` +
          `a type error\n${this.reports.output.slice(-3000)}`,
      );
    return this.reports.last - from;
  }

  /**
   * After one ordinary edit, change ten files at 250 ms intervals and then
   * flood the watcher. Repeat each clean wave with a distinct error per file.
   * Restoring the originals must yield a clean build.
   */
  public async stress(
    record: (
      name: string,
      ms: number,
      writeSpan?: number,
      builds?: string,
    ) => void,
    phase: (label: string) => void,
  ): Promise<void> {
    const src = path.join(this.directory, "src");
    const files = fs
      .readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
      .sort()
      .map((file) => path.join(src, file));
    for (const target of files)
      if (!this.originals.has(target))
        this.originals.set(target, fs.readFileSync(target, "utf8"));
    let revision = 0;
    for (const wave of TtscBenchmarkWatchBurst.plan(files.length)) {
      const name = wave.interval
        ? "10 files at 250 ms"
        : `${wave.files} files x ${wave.passes} without waits`;
      const targets = files.slice(0, wave.files);
      for (const errors of [false, true]) {
        const label = errors ? `${name}, errors` : name;
        phase(label);
        const key = (i: number, pass: number) =>
          `ttsc-burst-${revision + pass + 1}-${i}`;
        const expected = errors
          ? targets.map((_, i) => key(i, wave.passes - 1))
          : [];
        this.reports.beginWave();
        let count = this.reports.count;
        const start = performance.now();
        const times = await TtscBenchmarkWatchBurst.send(wave, (i, pass) => {
          const target = targets[i]!;
          const type = errors ? `: "${key(i, pass)}"` : "";
          count = this.reports.count;
          fs.writeFileSync(
            target,
            this.originals.get(target)! +
              `\nexport const probeBurst${i}${type} = ${pass};\n`,
          );
        });
        const written = performance.now();
        revision += wave.passes;
        await this.until(label, () => this.reports.count > count);
        await this.settle(0);
        this.reports.verify(expected);
        record(
          `${label}, total`,
          this.reports.last - start,
          written - start,
          this.reports.endWave(start),
        );
        record(`${label}, after last write`, this.reports.last - written);
        if (wave.interval && errors)
          expected.forEach((id, i) =>
            record(
              `${label}, per edit`,
              this.reports.seen.get(id)! - times[i]!,
            ),
          );
      }

      phase(`${name}, clean rebuild`);
      this.reports.beginWave();
      const repair = performance.now();
      const count = this.reports.count;
      for (const file of targets)
        fs.writeFileSync(file, this.originals.get(file)!);
      const restored = performance.now();
      await this.until("repair", () => this.reports.count > count);
      await this.settle(0);
      this.reports.verify([]);
      record(
        `${name}, clean rebuild`,
        this.reports.last - repair,
        restored - repair,
        this.reports.endWave(repair),
      );
    }
  }

  /** Waits until the session has nothing left to do, then `pause` milliseconds. */
  public async settle(pause: number): Promise<void> {
    const deadline = performance.now() + 600_000;
    for (;;) {
      const id = `settle-${++this.settles}`;
      const minimum = this.reports.count;
      const receipt: { builds?: unknown } = {};
      const status = () => this.reports.settlement(receipt.builds, minimum);
      this.settled.set(id, receipt);
      try {
        let sent = false;
        void this.send(id, "ttsc.watch.settle").then(
          () => {
            sent = true;
          },
          (error: Error) => {
            this.failure ??= error;
          },
        );
        await this.until(
          "settlement",
          () => sent && "builds" in receipt && status() !== "pending",
          deadline,
        );
        if (status() === "renew") continue;
        await sleep(pause);
        if (this.failure) throw this.failure;
        if (status() === "idle") return;
      } finally {
        this.settled.delete(id);
      }
    }
  }

  /**
   * Stop the watch and restore its sources. An earlier exit invalidates a
   * completed turn, even after its last receipt (#3257). During cleanup of a
   * failed turn, keep the original failure.
   */
  public async close(completed = true): Promise<void> {
    let failure: unknown;
    try {
      await this.stop();
    } catch (error) {
      failure = error;
      if (!this.drained)
        TtscBenchmarkPerformanceReleaseInstallation.detach(this.child);
    }
    for (const [target, original] of this.originals) {
      try {
        fs.writeFileSync(target, original);
      } catch (error) {
        failure ??= error;
      }
    }
    if (completed && failure !== undefined) throw failure;
  }

  /** A false return from send can mean backpressure. Its callback decides. */
  private send(
    id: string,
    type: "ttsc.watch.stop" | "ttsc.watch.settle",
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      this.child.send({ id, type }, (error: Error | null) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  /** The stop receipt can reach the parent after exit, before close (#3317). */
  private async stop(): Promise<void> {
    const running =
      !this.ended &&
      this.child.connected &&
      this.child.exitCode === null &&
      this.child.signalCode === null;
    const receipt: { status?: unknown } = {};
    if (running) this.stopping = receipt;
    const sent = running
      ? this.send("stop", "ttsc.watch.stop").catch((error: Error) => {
          this.failure ??= error;
          if (!this.ended) this.kill();
        })
      : Promise.resolve();
    const result = await this.join(Promise.all([sent, this.closed]));
    if (!result) {
      if (!this.ended && !this.child.killed) {
        this.kill();
        await this.join(this.closed);
      }
      throw this.failure ?? new Error("watch stop timed out");
    }
    if (this.failure) throw this.failure;
    if (!running) throw new Error(`watch ended before stop\n${this.stderr}`);
    if (!("status" in receipt))
      throw new Error(`missing watch stop receipt\n${this.stderr}`);
    const { code, signal } = result[1];
    const { status } = receipt;
    if (
      typeof status !== "number" ||
      !Number.isInteger(status) ||
      status < 0 ||
      status > 255 ||
      signal !== null ||
      code !== status ||
      this.reports.lastBuildFailed !== (status !== 0) ||
      (status !== 0 && this.kind !== "automovie")
    )
      throw new Error(
        `invalid watch stop: status=${status}, code=${code}, signal=${signal}\n` +
          this.stderr,
      );
  }

  /** A failed stop still owns a live launcher until it has been terminated. */
  private kill(): void {
    if (!this.end(this.child))
      throw new Error("could not kill watch", { cause: this.failure });
  }

  /** Bound a shutdown wait and retire its timer as soon as the owner closes. */
  private async join<T>(pending: Promise<T>): Promise<T | undefined> {
    const timeout = Promise.withResolvers<undefined>();
    const timer = setTimeout(() => timeout.resolve(undefined), 20_000).unref();
    try {
      return await Promise.race([pending, timeout.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Poll a condition until it holds or the launcher fails or times out. */
  private async until(
    what: string,
    holds: () => boolean,
    deadline: number = performance.now() + 600_000,
  ): Promise<void> {
    for (;;) {
      if (this.failure) throw this.failure;
      if (holds()) return;
      if (this.ended || performance.now() > deadline)
        throw new Error(
          `no ${what}\n${this.reports.output.slice(-3000)}\n${this.stderr}`,
        );
      await sleep(2);
    }
  }
}
