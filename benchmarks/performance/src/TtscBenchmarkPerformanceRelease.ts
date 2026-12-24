import { spawnSync } from "node:child_process";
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
 * Both run in turns on one machine, in the order A B B A, so that a drift of
 * the machine meets both alike. Reading the memory takes processor time, so a
 * time and a memory never come from the same run.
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
    // One turn takes minutes.
    "watch-rest": 5,
  };

  /** Turns that read the memory, whose spread is far smaller than a time's. */
  private static readonly MEMORY_TURNS: number = 3;

  /** Longer than a watch waits for an edit before its compiler host ends. */
  private static readonly REST: number = 330_000;

  private readonly installation: TtscBenchmarkPerformanceReleaseInstallation =
    new TtscBenchmarkPerformanceReleaseInstallation();
  private readonly report: TtscBenchmarkPerformanceReleaseReport =
    new TtscBenchmarkPerformanceReleaseReport();

  private constructor(
    private readonly lane: ITtscBenchmarkPerformanceRelease.Lane,
    private readonly turns: number,
  ) {}

  /** Runs the lane that the only argument names. */
  public static async main(arguments_: readonly string[]): Promise<void> {
    const lane: string | undefined =
      TtscBenchmarkPerformanceOption.parse(arguments_).positional[0];
    if (lane === undefined || !this.isLane(lane))
      throw new Error(`name one lane: ${Object.keys(this.TURNS).join(", ")}`);
    const comparison = new TtscBenchmarkPerformanceRelease(
      lane,
      TtscBenchmarkPerformanceOption.number(
        "TTSC_BENCH_RUNS",
        this.TURNS[lane],
      ),
    );
    await comparison.execute();
  }

  private static isLane(
    name: string,
  ): name is ITtscBenchmarkPerformanceRelease.Lane {
    return Object.hasOwn(this.TURNS, name);
  }

  private async execute(): Promise<void> {
    try {
      if (this.lane === "automovie") this.installation.installAutomovie();
      else this.installation.install();
      await this.measure();
      this.report.write({
        candidate: spawnSync("git", ["rev-parse", "HEAD"], {
          cwd: TtscBenchmarkConstant.REPOSITORY_ROOT,
          encoding: "utf8",
        }).stdout.trim(),
        lane: this.lane,
        platform: `${process.platform}-${process.arch}`,
        processors: os.availableParallelism(),
        release: this.installation.version("release"),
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
      case "watch-rest":
        return this.rest();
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

  /**
   * Runs `task` in turns for both variants. The first turn is discarded: it
   * fills what the variants share, such as the system's page cache.
   */
  private async alternate(
    task: (
      variant: ITtscBenchmarkPerformanceRelease.Variant,
      record: TtscBenchmarkPerformanceRelease.Recorder,
      observed: boolean,
    ) => Promise<void>,
    memoryTurns: number = TtscBenchmarkPerformanceRelease.MEMORY_TURNS,
  ): Promise<void> {
    for (const observed of [false, true]) {
      const first: number = observed ? 0 : -1;
      const count: number = observed ? memoryTurns : this.turns;
      for (let turn: number = first; turn < count; ++turn) {
        const variants =
          turn % 2 === 0
            ? TtscBenchmarkPerformanceReleaseInstallation.VARIANTS
            : [
                ...TtscBenchmarkPerformanceReleaseInstallation.VARIANTS,
              ].reverse();
        for (const variant of variants) {
          const said: string[] = [];
          await task(
            variant,
            (name, unit, value) => {
              if ((unit === "MiB") !== observed) return;
              if (value === undefined) {
                said.push(`${name} not read`);
                return;
              }
              said.push(`${name} ${value.toFixed(1)} ${unit}`);
              if (turn >= 0) this.report.record(name, unit, variant, value);
            },
            observed,
          );
          process.stdout.write(`${turn} ${variant}: ${said.join(", ")}\n`);
        }
      }
    }
  }

  /** Records one finished command by its time and its peak. */
  private finish(
    record: TtscBenchmarkPerformanceRelease.Recorder,
    name: string,
    run: ITtscBenchmarkPerformanceRelease.IRun,
  ): void {
    record(name, "ms", run.wall);
    record(`${name}, peak`, "MiB", run.peak);
  }

  /** Runs `task` while a source of the project holds an edit. */
  private async edited<T>(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    kind: ITtscBenchmarkPerformanceRelease.Kind,
    task: () => Promise<T>,
  ): Promise<T> {
    const file: string = path.join(
      this.installation.project(variant, kind),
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

  private async launch(
    kind: ITtscBenchmarkPerformanceRelease.Kind,
  ): Promise<void> {
    await this.alternate(async (variant, record, observed) => {
      const ttsc: string = this.installation.file(
        variant,
        "ttsc",
        "lib/launcher/ttsc.js",
      );
      const ttsx: string = this.installation.file(
        variant,
        "ttsc",
        "lib/launcher/ttsx.js",
      );
      for (const [name, arguments_] of [
        ["ttsc --noEmit", [ttsc, "--noEmit", "-p", "tsconfig.json"]],
        ["ttsc", [ttsc, "-p", "tsconfig.json"]],
        ["ttsx", [ttsx, "src/entry.ts"]],
      ] as const) {
        const run = async (state: string): Promise<void> =>
          this.finish(
            record,
            `${name}, ${kind}, ${state}`,
            await this.installation.run(variant, kind, arguments_, observed),
          );
        this.installation.empty(variant);
        await run("empty cache");
        await run("nothing changed");
        await this.edited(variant, kind, () => run("one file edited"));
      }
    });
  }

  private async lint(): Promise<void> {
    await this.alternate(async (variant, record, observed) => {
      const run = async (command: string, state: string): Promise<void> =>
        this.finish(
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
      await this.edited(variant, "lint", () => run("check", "one file edited"));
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
        ? await TtscBenchmarkPerformanceReleaseMemory.ready()
        : undefined;
      const session = new TtscBenchmarkPerformanceReleaseWatch(
        this.installation,
        variant,
        kind,
      );
      memory?.follow(session.pid);
      try {
        const name: string = `watch, ${kind}`;
        // AutoMovie has findings of its own at the measured commit.
        const first: number = await session.first(kind !== "automovie");
        await session.settle(500);
        const round = (
          index: number,
        ): TtscBenchmarkPerformanceRelease.IEdit[] =>
          TtscBenchmarkPerformanceRelease.round(kind, index);
        if (memory === undefined) {
          record(`${name}, launch to first report`, "ms", first);
          for (let index: number = 0; index < 6; ++index)
            for (const edit of round(index)) {
              record(
                `${name}, ${edit.name}`,
                "ms",
                await session.edit(edit.change),
              );
              await session.settle(150);
            }
          // Longer than a resident process waits before it gives memory back.
          await session.settle(3_000);
          record(
            `${name}, edit after a pause`,
            "ms",
            await session.edit(round(6)[0]!.change),
          );
          await session.settle(0);
          return;
        }
        record(`${name}, peak of the first build`, "MiB", memory.peak);
        await session.settle(4_500);
        record(`${name}, 5 s after the first build`, "MiB", await memory.now());
        memory.reset();
        for (let index: number = 0; index < 6; ++index)
          for (const edit of round(index)) {
            await session.edit(edit.change);
            await session.settle(500);
          }
        record(`${name}, peak of the edits`, "MiB", memory.peak);
        await session.settle(4_500);
        record(`${name}, 5 s after the edits`, "MiB", await memory.now());
        await sleep(55_000);
        record(`${name}, a minute after the edits`, "MiB", await memory.now());
      } finally {
        await memory?.stop();
        await session.close();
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

  /**
   * Measures an edit after minutes without one, and the memory meanwhile.
   *
   * One session of each variant stays open for every turn, and both wait at
   * once. Their edits follow one another.
   */
  private async rest(): Promise<void> {
    const sessions: Map<
      ITtscBenchmarkPerformanceRelease.Variant,
      TtscBenchmarkPerformanceReleaseWatch
    > = new Map();
    try {
      for (const variant of TtscBenchmarkPerformanceReleaseInstallation.VARIANTS) {
        this.installation.empty(variant);
        const session = new TtscBenchmarkPerformanceReleaseWatch(
          this.installation,
          variant,
          "plain",
        );
        sessions.set(variant, session);
        await session.first();
        await session.edit();
        await session.settle(0);
      }
      // The second variant of a turn waited together with the first one.
      let rested: boolean = false;
      await this.alternate(async (variant, record, observed) => {
        if (!rested) await sleep(TtscBenchmarkPerformanceRelease.REST);
        rested = !rested;
        const session: TtscBenchmarkPerformanceReleaseWatch =
          sessions.get(variant)!;
        const memory: TtscBenchmarkPerformanceReleaseMemory | undefined =
          observed
            ? await TtscBenchmarkPerformanceReleaseMemory.ready()
            : undefined;
        try {
          memory?.follow(session.pid);
          const idle: number | undefined = await memory?.now();
          memory?.reset();
          const took: number = await session.edit();
          await session.settle(500);
          record("watch, five minutes after an edit", "MiB", idle);
          record("watch, edit after a rest", "ms", took);
          record("watch, peak of the edit after a rest", "MiB", memory?.peak);
        } finally {
          await memory?.stop();
        }
      });
    } finally {
      for (const session of sessions.values()) await session.close();
    }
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
      this.finish(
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
   * and a value that could not be read counts as no sample.
   */
  export type Recorder = (
    name: string,
    unit: ITtscBenchmarkPerformanceRelease.Unit,
    value: number | undefined,
  ) => void;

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
