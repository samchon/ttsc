import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import { TtscBenchmarkPerformanceOption } from "./TtscBenchmarkPerformanceOption.ts";
import { TtscBenchmarkPerformanceReleaseHost } from "./TtscBenchmarkPerformanceReleaseHost.ts";
import { TtscBenchmarkPerformanceReleaseInstallation } from "./TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TtscBenchmarkPerformanceReleaseMemory } from "./TtscBenchmarkPerformanceReleaseMemory.ts";
import { TtscBenchmarkPerformanceReleaseReport } from "./TtscBenchmarkPerformanceReleaseReport.ts";
import { TtscBenchmarkPerformanceReleaseWatch } from "./TtscBenchmarkPerformanceReleaseWatch.ts";
import type { ITtscBenchmarkPerformanceRelease } from "./structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * Compares the published ttsc with the checkout across the product.
 *
 * Both versions run on one machine in alternating turns, so that neither the
 * machine nor a change of its speed decides a verdict (samchon/ttsc#3598). A
 * run can also measure one version, for a report to join with another one.
 * Reading memory takes processor time, so timing and memory samples always come
 * from separate runs.
 */
export class TtscBenchmarkPerformanceRelease {
  /** Measured turns of each variant, unless `TTSC_BENCH_RUNS` says otherwise. */
  private static readonly TURNS: Record<
    ITtscBenchmarkPerformanceRelease.Lane,
    number
  > = {
    // One turn has dozens of edits.
    automovie: 5,
    bundler: 5,
    launch: 9,
    lint: 7,
    metro: 7,
    // One turn takes minutes.
    "plugin-lint": 3,
    "plugin-strip": 3,
    watch: 11,
  };

  /**
   * Turns that read the memory of each variant, where one takes minutes. The
   * lanes of short commands read it in as many turns as the time: the peak of
   * one `ttsc` moves by 35 MiB between equal runs, so two lists of three
   * samples often lie apart by chance.
   */
  private static readonly MEMORY_TURNS: number = 3;

  private readonly installation: TtscBenchmarkPerformanceReleaseInstallation;
  private readonly report: TtscBenchmarkPerformanceReleaseReport =
    new TtscBenchmarkPerformanceReleaseReport();
  /** Peak process splits in watch measurement order, initially empty. */
  private readonly editPeaks: ITtscBenchmarkPerformanceRelease.IEditPeak[] = [];

  private constructor(
    private readonly lane: ITtscBenchmarkPerformanceRelease.Lane,
    private readonly turns: number,
    private readonly variant?: ITtscBenchmarkPerformanceRelease.Variant,
  ) {
    this.installation = new TtscBenchmarkPerformanceReleaseInstallation(
      variant,
    );
  }

  /** Run both versions, a single one, or join completed samples of each. */
  public static async main(arguments_: readonly string[]): Promise<void> {
    const [lane, variant, extra] = arguments_.filter(
      (argument) => argument !== "--",
    );
    if (extra !== undefined) throw new Error(`unexpected argument ${extra}`);
    if (lane === "compare" && variant !== undefined)
      throw new Error(`unexpected argument ${variant}`);
    if (lane === "compare")
      return TtscBenchmarkPerformanceReleaseReport.compare();
    if (lane === undefined || !this.isLane(lane))
      throw new Error(`name one lane: ${Object.keys(this.TURNS).join(", ")}`);
    if (variant !== undefined) {
      if (
        (variant !== "release" && variant !== "candidate") ||
        (lane !== "watch" && lane !== "launch") ||
        !process.env.TTSC_BENCH_RELEASE
      )
        throw new Error("Expected launch/watch, release/candidate and a pin");
    }
    const comparison = new TtscBenchmarkPerformanceRelease(
      lane,
      TtscBenchmarkPerformanceOption.number(
        "TTSC_BENCH_RUNS",
        this.TURNS[lane],
      ),
      variant,
    );
    await comparison.execute();
  }

  private static isLane(
    name: string,
  ): name is ITtscBenchmarkPerformanceRelease.Lane {
    return Object.hasOwn(this.TURNS, name);
  }

  /**
   * Commit that the checkout holds.
   *
   * @param read Runs git, by default a process of its own.
   */
  public static candidate(
    read: () => Pick<
      SpawnSyncReturns<string>,
      "error" | "status" | "stderr" | "stdout"
    > = () =>
      spawnSync("git", ["--no-optional-locks", "rev-parse", "HEAD"], {
        cwd: TtscBenchmarkConstant.REPOSITORY_ROOT,
        encoding: "utf8",
      }),
  ): string {
    const { error, status, stderr, stdout } = read();
    if (status !== 0)
      throw new Error(
        `git names no commit of the checkout: ${error?.message ?? stderr}`,
      );
    return stdout.trim();
  }

  private async execute(): Promise<void> {
    try {
      // A report without it is refused, so ask before the long measurement.
      const candidate: string = TtscBenchmarkPerformanceRelease.candidate();
      if (this.lane === "automovie") this.installation.installAutomovie();
      else this.installation.install();
      const release =
        this.variant === "candidate"
          ? process.env.TTSC_BENCH_RELEASE!
          : this.installation.version("release");
      // The default of a paired run is a tag, which names no version.
      const pin = process.env.TTSC_BENCH_RELEASE ?? "";
      if ((this.variant === "release" || /^\d/.test(pin)) && release !== pin)
        throw new Error(`Unexpected installed ttsc version ${release}`);
      await this.measure();
      const model = os.cpus()[0]?.model.trim() || "unknown";
      this.report.write({
        variant: this.variant,
        ...(this.editPeaks.length ? { editPeaks: this.editPeaks } : {}),
        candidate,
        lane: this.lane,
        platform: `${process.platform}-${process.arch}`,
        processors: os.availableParallelism(),
        cpuModels: Object.fromEntries(
          this.installation.variants.map((variant) => [variant, model]),
        ),
        release,
      });
    } finally {
      this.installation.dispose();
    }
  }

  private async measure(): Promise<void> {
    switch (this.lane) {
      case "launch":
        await this.launch("plain");
        await this.installation.prepare("strip");
        return this.launch("strip");
      case "lint":
        await this.installation.prepare("lint");
        return this.lint();
      case "watch":
        await this.watch("plain");
        await this.installation.prepare("lint");
        return this.watch("lint");
      case "automovie":
        await this.installation.prepare("automovie");
        return this.watch("automovie");
      case "bundler":
        await this.installation.prepare("strip");
        for (const name of TtscBenchmarkPerformanceReleaseHost.BUNDLERS)
          await this.bundler(name);
        return;
      case "metro":
        await this.installation.prepare("strip");
        return this.metro();
      case "plugin-strip":
        return this.plugin("strip");
      case "plugin-lint":
        return this.plugin("lint");
    }
  }

  /** Runs `task` in the turns that the lane takes for time and memory. */
  private alternate(
    task: TtscBenchmarkPerformanceRelease.IAlternateProps["task"],
    memoryTurns: number = this.lane === "launch" || this.lane === "lint"
      ? this.turns
      : TtscBenchmarkPerformanceRelease.MEMORY_TURNS,
  ): Promise<void> {
    return TtscBenchmarkPerformanceRelease.alternate({
      log: (line) => process.stdout.write(line),
      memoryTurns,
      report: this.report,
      task,
      turns: this.turns,
      variants: this.installation.variants,
    });
  }

  /**
   * Runs `task` for every variant in every turn. Two variants run in the order
   * A B B A, so neither always runs first. The first turn of the times is
   * discarded: it fills what the variants share, such as the system's page
   * cache.
   */
  public static async alternate(
    props: TtscBenchmarkPerformanceRelease.IAlternateProps,
  ): Promise<void> {
    for (const observed of [false, true]) {
      const first: number = observed ? 0 : -1;
      const count: number = observed ? props.memoryTurns : props.turns;
      for (let turn: number = first; turn < count; ++turn) {
        const order =
          turn % 2 === 0 ? props.variants : [...props.variants].reverse();
        for (const variant of order) {
          const said: string[] = [];
          const details: string[] = [];
          await props.task(
            variant,
            (name, unit, value, writeSpan, detail) => {
              if ((unit === "MiB") !== observed) return;
              if (value === undefined) {
                said.push(`${name} not read`);
                return;
              }
              said.push(`${name} ${value.toFixed(1)} ${unit}`);
              if (typeof detail === "string") {
                // Synchronous bursts delay stdout delivery until the final
                // write. These are arrival times, even for earlier builds.
                const span =
                  writeSpan === undefined
                    ? ""
                    : ` (writes through ${writeSpan.toFixed(1)} ms)`;
                details.push(`markers: ${name} ${detail}${span}`);
              } else if (detail)
                details.push(`memory: ${name} ${JSON.stringify(detail)}`);
              if (turn >= 0)
                props.report.record(name, unit, variant, value, writeSpan);
            },
            observed,
          );
          props.log(`${turn} ${variant}: ${said.join(", ")}\n`);
          for (const detail of details)
            props.log(`${turn} ${variant} ${detail}\n`);
        }
      }
    }
  }

  /** Records one finished command by its time and its peak. */
  private static finish(
    record: TtscBenchmarkPerformanceRelease.Recorder,
    name: string,
    run: ITtscBenchmarkPerformanceRelease.IRun,
  ): void {
    record(name, "ms", run.wall);
    record(`${name}, peak`, "MiB", run.peak, undefined, run.breakdown);
  }

  /** Runs `task` while a source of the project holds an edit. */
  private static async edited<T>(
    project: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const file: string = path.join(
      project,
      TtscBenchmarkPerformanceReleaseInstallation.EDITED,
    );
    const original: string = fs.readFileSync(file, "utf8");
    fs.writeFileSync(
      file,
      original + TtscBenchmarkPerformanceReleaseInstallation.addition(1),
    );
    try {
      return await task();
    } finally {
      fs.writeFileSync(file, original);
    }
  }

  private async launch(kind: "plain" | "strip"): Promise<void> {
    await this.alternate((variant, record, observed) =>
      TtscBenchmarkPerformanceRelease.launchTurn(
        this.installation,
        variant,
        kind,
        record,
        observed,
      ),
    );
  }

  /** Verify each cold, unchanged and edited result before recording it. */
  public static async launchTurn(
    installation: Pick<
      TtscBenchmarkPerformanceReleaseInstallation,
      "empty" | "file" | "project" | "run"
    >,
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    kind: "plain" | "strip",
    record: TtscBenchmarkPerformanceRelease.Recorder,
    observed: boolean,
  ): Promise<void> {
    const ttsc = installation.file(variant, "ttsc", "lib/launcher/ttsc.js");
    const ttsx = installation.file(variant, "ttsc", "lib/launcher/ttsx.js");
    const project = installation.project(variant, kind);
    const source = TtscBenchmarkPerformanceReleaseInstallation.EDITED;
    const outDir = path.join(project, "lib");
    const output = path.join(
      outDir,
      path.posix.relative("src", source).replace(/\.ts$/, ".js"),
    );
    const edit = "one file edited";
    for (const [name, arguments_] of [
      ["ttsc --noEmit", [ttsc, "--noEmit", "-p", "tsconfig.json"]],
      ["ttsc", [ttsc, "-p", "tsconfig.json"]],
      ["ttsx", [ttsx, "src/entry.ts"]],
    ] as const) {
      const run = async (state: string): Promise<void> => {
        const label = `${name}, ${kind}, ${state}`;
        const result = await installation.run(
          variant,
          kind,
          arguments_,
          observed,
        );
        // The timer and sampler have stopped. Check for stray files before
        // the next cleanup and stale emits before recording (#3573, #3244).
        if (name === "ttsc --noEmit") {
          const stat = fs.lstatSync(outDir, { throwIfNoEntry: false });
          if (
            stat &&
            (!stat.isDirectory() ||
              fs
                .readdirSync(outDir, { recursive: true, withFileTypes: true })
                .some((entry) => !entry.isDirectory()))
          )
            throw new Error(`Unexpected output for ${variant} ${label}`);
        } else if (name === "ttsc") {
          const text = fs.readFileSync(output, "utf8");
          const edited = state === edit;
          if (
            !/\bfunction\s+serializeCompilerError\s*\(/.test(text) ||
            text.includes("probe-1-end") !== edited ||
            text.includes("strip-me-1") !== (edited && kind === "plain")
          )
            throw new Error(`Unexpected emit for ${variant} ${label}`);
        } else if (name === "ttsx") {
          // The entry does not import the edited source.
          const lines = result.stdout.match(/^RESULT[^\r\n]*/gm);
          if (lines?.length !== 1 || lines[0] !== "RESULT {}")
            throw new Error(`Unexpected runtime result (${variant} ${label})`);
        }
        this.finish(record, label, result);
      };
      installation.empty(variant);
      await run("empty cache");
      await run("nothing changed");
      await this.edited(project, () => run(edit));
    }
  }

  private async lint(): Promise<void> {
    await this.alternate(async (variant, record, observed) => {
      const run = async (command: string, state: string): Promise<void> =>
        TtscBenchmarkPerformanceRelease.finish(
          record,
          `ttsc ${command}, ${state}`,
          await this.installation.run(
            variant,
            "lint",
            [
              this.installation.file(variant, "ttsc", "lib/launcher/ttsc.js"),
              command,
              "-p",
              "tsconfig.json",
            ],
            observed,
          ),
        );
      this.installation.empty(variant);
      await run("check", "empty cache");
      await run("check", "nothing changed");
      await TtscBenchmarkPerformanceRelease.edited(
        this.installation.project(variant, "lint"),
        () => run("check", "one file edited"),
      );
      this.installation.empty(variant);
      await run("format", "files to rewrite");
      await run("format", "already formatted");
      this.installation.restore(variant, "lint");
    });
  }

  private async watch(
    kind: ITtscBenchmarkPerformanceRelease.Kind,
  ): Promise<void> {
    await this.alternate(async (variant, record, observed) => {
      this.installation.empty(variant);
      const memory: TtscBenchmarkPerformanceReleaseMemory | undefined = observed
        ? await TtscBenchmarkPerformanceReleaseMemory.watch()
        : undefined;
      let opened: TtscBenchmarkPerformanceReleaseWatch | undefined;
      let completed = false;
      try {
        const session = new TtscBenchmarkPerformanceReleaseWatch(
          this.installation,
          variant,
          kind,
        );
        opened = session;
        memory?.follow(session.pid);
        const name: string = `watch, ${kind}`;
        // AutoMovie has findings of its own at the measured commit.
        const first: number = await session.first(kind !== "automovie");
        await session.settle(500);
        const round = (
          index: number,
        ): TtscBenchmarkPerformanceRelease.IEdit[] =>
          TtscBenchmarkPerformanceRelease.round(kind, index);
        const edits = async (pause: number): Promise<void> => {
          const phase = (label: string) => {
            if (memory) memory.phase = label;
          };
          const timing = (
            label: string,
            ms: number,
            writeSpan?: number,
            builds?: string,
          ) => record(`${name}, ${label}`, "ms", ms, writeSpan, builds);
          for (let index = 0; index < 6; ++index) {
            for (const edit of round(index)) {
              phase(edit.name);
              timing(edit.name, await session.edit(edit.change));
              await session.settle(pause);
            }
            if (index === 0 && kind !== "automovie")
              await session.stress(timing, phase);
          }
        };
        if (memory === undefined) {
          record(`${name}, launch to first report`, "ms", first);
          await edits(150);
          // Longer than a resident process waits before it gives memory back.
          await session.settle(3_000);
          record(
            `${name}, edit after a pause`,
            "ms",
            await session.edit(round(6)[0]!.change),
          );
          await session.settle(0);
          completed = true;
          return;
        }
        const settle = () => session.settle(4_500);
        const built = await memory.idle(settle);
        record(`${name}, peak of the first build`, "MiB", memory.peak);
        record(`${name}, 5 s after the first build`, "MiB", built?.total);
        memory.reset();
        await edits(500);
        const edited = await memory.idle(settle);
        const peak = memory.breakdown;
        record(`${name}, peak of the edits`, "MiB", peak?.total);
        if (peak) this.editPeaks.push({ kind, variant, ...peak });
        const idle = (
          when: string,
          table: ITtscBenchmarkPerformanceRelease.IReading | undefined,
        ) =>
          record(
            `${name}, ${when} after the edits`,
            "MiB",
            table?.total,
            undefined,
            table,
          );
        idle("5 s", edited);
        await sleep(55_000);
        idle("a minute", await memory.idle());
        completed = true;
      } finally {
        try {
          await memory?.stop();
        } catch (error) {
          // Preserve the first error from measurement or cleanup (#3406).
          if (completed) {
            completed = false;
            throw error;
          }
        } finally {
          await opened?.close(completed);
        }
      }
    });
  }

  /**
   * The edits of one round of a watch session, in their order.
   *
   * @param index Number of the round, from 0.
   */
  private static round(
    kind: ITtscBenchmarkPerformanceRelease.Kind,
    index: number,
  ): TtscBenchmarkPerformanceRelease.IEdit[] {
    if (kind !== "automovie")
      return [{ name: index === 0 ? "first edit" : "later edit" }];
    const file: string = "src/index.ts";
    return [
      {
        name: index === 0 ? "first edit" : "edit of the entry file",
        change: {
          file,
          addition: `\nexport const probe${index} = "probe-${index}";\n`,
          error: false,
        },
      },
      {
        name: "edit of a type that other files use",
        change: {
          file: "src/schema/IAutoMovieHumanIdentitySchema.ts",
          addition: `\nexport type Probe${index} = ${index};\n`,
          error: false,
        },
      },
      {
        name: "edit that adds a type error",
        change: {
          file,
          addition: `\nexport const probe${index}: number = "probe";\n`,
          error: true,
        },
      },
      {
        name: "edit that removes the type error",
        change: { file, addition: "", error: false },
      },
    ];
  }

  /** Runs a role of the host process and records its times or its memory. */
  private async host(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    record: TtscBenchmarkPerformanceRelease.Recorder,
    observed: boolean,
    props: TtscBenchmarkPerformanceRelease.IHostProps,
  ): Promise<void> {
    const run: ITtscBenchmarkPerformanceRelease.IRun =
      await this.installation.run(
        variant,
        "strip",
        [
          path.join(import.meta.dirname, "executable/release-host.ts"),
          props.role,
          path.join(
            this.installation.project(variant, "strip"),
            TtscBenchmarkPerformanceReleaseInstallation.EDITED,
          ),
          path.join(
            TtscBenchmarkConstant.REPOSITORY_ROOT,
            "tests/test-e2e/package.json",
          ),
          this.installation.file(variant, "", ""),
          props.bundler ?? "",
        ],
        observed,
      );
    const line: string | undefined = /^RESULT (.*)$/m.exec(run.stdout)?.[1];
    if (line === undefined) throw new Error(`no result\n${run.stdout}`);
    const { times, used } = JSON.parse(
      line,
    ) as ITtscBenchmarkPerformanceRelease.IHostResult;
    for (const [key, values] of Object.entries(times))
      for (const value of values)
        record(props.name(props.labels[key] ?? key), "ms", value);
    record(props.name("peak"), "MiB", run.peak);
    if (used !== undefined) {
      record(props.name("used by JavaScript after the edits"), "MiB", used);
      record(
        props.name("native processes 5 s after the last edit"),
        "MiB",
        run.native,
      );
    }
  }

  private async bundler(bundler: string): Promise<void> {
    await this.alternate(async (variant, record, observed) => {
      this.installation.empty(variant);
      for (const state of ["empty cache", "nothing changed"])
        await this.host(variant, record, observed, {
          bundler,
          labels: { build: "time" },
          name: (what) => `${bundler} build, ${state}, ${what}`,
          role: "build",
        });
      await this.host(variant, record, observed, {
        bundler,
        labels: { edit: "one file edited", start: "first build" },
        name: (what) => `${bundler} watch, ${what}`,
        role: "watch",
      });
    });
  }

  private async metro(): Promise<void> {
    await this.alternate(async (variant, record, observed) => {
      this.installation.empty(variant);
      for (const state of ["empty cache", "nothing changed"])
        await this.host(variant, record, observed, {
          labels: {
            again: "every file again",
            all: "every file",
            config: "withTtsc",
            edit: "one file edited",
            first: "first file of a worker",
            key: "cache key",
          },
          name: (what) => `Metro, ${state}, ${what}`,
          role: "metro",
        });
    });
  }

  /** Builds one Go plugin with no Go object and no cache to start from. */
  private async plugin(kind: "strip" | "lint"): Promise<void> {
    await this.alternate(async (variant, record, observed) => {
      this.installation.empty(variant, true);
      TtscBenchmarkPerformanceRelease.finish(
        record,
        `ttsc prepare, @ttsc/${kind}, nothing built`,
        await this.installation.run(
          variant,
          kind,
          [
            this.installation.file(variant, "ttsc", "lib/launcher/ttsc.js"),
            "prepare",
            "-p",
            "tsconfig.json",
          ],
          observed,
        ),
      );
    }, 1);
  }
}

/** Types of the release comparison's own steps. */
export namespace TtscBenchmarkPerformanceRelease {
  /**
   * Takes one sample. It ignores a unit that the present turn does not measure,
   * and a value that could not be read counts as no sample. Marker offsets in
   * ms and process splits in MiB go to the turn log only.
   */
  export type Recorder = (
    name: string,
    unit: ITtscBenchmarkPerformanceRelease.Unit,
    value: number | undefined,
    writeSpan?: number,
    detail?: string | ITtscBenchmarkPerformanceRelease.IReading,
  ) => void;

  /** Turns of one comparison and the work that each of them does. */
  export interface IAlternateProps {
    /** Receives one line for each finished variant and each detail of it. */
    log: (line: string) => void;

    /** Turns that read the memory. */
    memoryTurns: number;

    /** Takes the samples of every turn that counts. */
    report: Pick<TtscBenchmarkPerformanceReleaseReport, "record">;

    /** Measures one variant once. `observed` tells a memory turn from a time. */
    task: (
      variant: ITtscBenchmarkPerformanceRelease.Variant,
      record: Recorder,
      observed: boolean,
    ) => Promise<void>;

    /** Turns that take the time, without the discarded one. */
    turns: number;

    /** Variants in the order of the first counted turn. */
    variants: readonly ITtscBenchmarkPerformanceRelease.Variant[];
  }

  /** One edit of a watch session. */
  export interface IEdit {
    /** What the measure of the edit is called. */
    name: string;

    /** The edit; without one, the next numbered edit of the copied project. */
    change?: ITtscBenchmarkPerformanceRelease.IChange;
  }

  /** One start of the host process. */
  export interface IHostProps {
    /** What the process does. */
    role: "build" | "watch" | "metro";

    /** Bundler to build with; Metro has none. */
    bundler?: string;

    /** Names of the reported times by the key that the process uses. */
    labels: Record<string, string>;

    /** Makes the name of a measure from what it is about. */
    name: (what: string) => string;
  }
}
