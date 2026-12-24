import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkPerformanceReleaseInstallation } from "./TtscBenchmarkPerformanceReleaseInstallation.ts";
import type { ITtscBenchmarkPerformanceRelease } from "./structures/ITtscBenchmarkPerformanceRelease.ts";

/** One `ttsc --watch --noEmit` session over a project. */
export class TtscBenchmarkPerformanceReleaseWatch {
  /** Process identifier of the launcher. */
  public readonly pid: number;

  private readonly started: number;
  private readonly child: ChildProcess;
  private readonly exit: Promise<void>;
  private readonly builds: number[] = [];
  private readonly settled: Set<string> = new Set();
  private readonly directory: string;
  private readonly originals: Map<string, string> = new Map();
  private text: string = "";
  private ended: boolean = false;
  private edits: number = 0;
  private settles: number = 0;

  /** Starts the session. */
  public constructor(
    installation: TtscBenchmarkPerformanceReleaseInstallation,
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    kind: ITtscBenchmarkPerformanceRelease.Kind,
  ) {
    this.directory = installation.project(variant, kind);
    this.started = performance.now();
    this.child = fork(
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
    this.pid = this.child.pid!;
    for (const stream of [this.child.stdout!, this.child.stderr!])
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        this.text += chunk;
        const count: number =
          this.text.split(/watch build (?:complete|failed)/).length - 1;
        while (this.builds.length < count) this.builds.push(performance.now());
      });
    this.child.on("message", (message: { id?: string; type?: string }) => {
      if (message.type === "ttsc.watch.settled" && message.id !== undefined)
        this.settled.add(message.id);
    });
    this.exit = new Promise((resolve) => {
      this.child.once("exit", () => {
        this.ended = true;
        resolve();
      });
    });
  }

  /**
   * Time from the start of the process to its first report, in milliseconds.
   *
   * @param clean Whether the project must have no finding.
   */
  public async first(clean: boolean = true): Promise<number> {
    await this.until("first build", () => this.builds.length > 0);
    if (
      clean &&
      (this.text.includes("error TS") || this.text.includes("build failed"))
    )
      throw new Error(
        `the first watch build failed\n${this.text.slice(-3000)}`,
      );
    return this.builds[0]! - this.started;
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
    const count: number = this.builds.length;
    const said: number = this.text.length;
    const from: number = performance.now();
    fs.writeFileSync(target, original + change.addition);
    await this.until("report of an edit", () => this.builds.length > count);
    const took: number = this.builds[count]! - from;
    // A write can be heard before it is complete, and then has two reports.
    await this.settle(0);
    if (
      this.text
        .slice(said)
        .split("\n")
        .some(
          (line) =>
            line.includes(path.basename(change.file)) &&
            line.includes("TS2322"),
        ) !== change.error
    )
      throw new Error(
        `${change.file} was reported ${change.error ? "without" : "with"} ` +
          `a type error\n${this.text.slice(said).slice(-3000)}`,
      );
    return took;
  }

  /** Waits until the session has nothing left to do, then `pause` milliseconds. */
  public async settle(pause: number): Promise<void> {
    const id: string = `settle-${++this.settles}`;
    this.child.send({ id, type: "ttsc.watch.settle" });
    await this.until("settlement", () => this.settled.has(id));
    await sleep(pause);
  }

  /** Ends the session and restores the edited sources. */
  public async close(): Promise<void> {
    if (!this.ended) this.child.send({ id: "stop", type: "ttsc.watch.stop" });
    await Promise.race([this.exit, sleep(20_000, undefined, { ref: false })]);
    if (!this.ended) this.child.kill("SIGKILL");
    await this.exit;
    for (const [target, original] of this.originals)
      fs.writeFileSync(target, original);
  }

  private async until(what: string, holds: () => boolean): Promise<void> {
    const deadline: number = performance.now() + 600_000;
    while (!holds()) {
      if (this.ended || performance.now() > deadline)
        throw new Error(`no ${what}\n${this.text.slice(-3000)}`);
      await sleep(2);
    }
  }
}
