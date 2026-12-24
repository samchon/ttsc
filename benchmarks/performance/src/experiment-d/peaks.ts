// Temporary experiment. Which process holds the peak of a plain `ttsc`, and
// whether the peak follows the version of the launcher or the project directory.
//
// The benchmark compares two launchers in two directories. Here each launcher
// also compiles the project of the other, with the same compiler, so a
// difference belongs either to the launcher or to the place.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkPerformanceReleaseInstallation as Installation } from "../TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TtscBenchmarkPerformanceReleaseReport as Report } from "../TtscBenchmarkPerformanceReleaseReport.ts";

type Variant = "release" | "candidate";

/** One process in one table. */
interface IProcess {
  pid: number;
  parent: number;
  name: string;
  /** Resident memory in MiB. */
  resident: number;
  /** Largest resident memory so far in MiB, as the system keeps it. */
  highest: number;
}

/** What one command held. */
interface IPeak {
  sum: number;
  launcherThen: number;
  compilerThen: number;
  othersThen: number;
  launcherOwn: number;
  compilerOwn: number;
  collections: number;
  lastGoal: number;
  largestHeap: number;
  tables: number;
  wall: number;
}

const VARIANTS: readonly Variant[] = ["release", "candidate"];
const ARMS = VARIANTS.flatMap((launcher) =>
  VARIANTS.map((project) => ({ launcher, project })),
);
const STATES = [
  "ttsc --noEmit, empty cache",
  "ttsc, empty cache",
  "ttsc, nothing changed",
] as const;
const turns: number = Number(process.argv[2] ?? 30);
const installation = new Installation();

let listen: ((table: IProcess[]) => void) | undefined;
let members: Set<number> = new Set();
let running: boolean = true;

/** Reads one table after another until the end of the experiment. */
function follow(): { ready: Promise<void>; close: () => void } {
  if (process.platform === "linux") {
    const loop = async (): Promise<void> => {
      while (running) {
        if (listen !== undefined) listen(linux());
        await sleep(5);
      }
    };
    void loop();
    return { ready: Promise.resolve(), close: () => {} };
  }
  if (process.platform !== "win32")
    throw new Error(`no table on ${process.platform}`);
  const child: ChildProcess = spawn(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "while ($true) { " +
        "$rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,PeakWorkingSetSize,Name | " +
        'ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.PeakWorkingSetSize) $($_.Name)" }; ' +
        '[Console]::Out.WriteLine(($rows -join "`n") + "`n."); ' +
        "Start-Sleep -Milliseconds 5 }",
    ],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
  );
  let lines: string[] = [];
  let rest: string = "";
  const ready = new Promise<void>((resolve, reject) => {
    child.once("exit", (code) => {
      if (!running) return;
      reject(new Error(`the table reader ended with ${code}`));
    });
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      const parts = (rest + chunk).split(/\r?\n/);
      rest = parts.pop()!;
      for (const line of parts)
        if (line === ".") {
          resolve();
          listen?.(windows(lines));
          lines = [];
        } else lines.push(line);
    });
  });
  return { ready, close: () => void child.kill() };
}

function linux(): IProcess[] {
  const table: IProcess[] = [];
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const text = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      const end = text.lastIndexOf(")");
      const fields = text.slice(end + 2).split(" ");
      const resident = (Number(fields[21]) * 4096) / 1_048_576;
      const status = members.has(Number(name))
        ? /^VmHWM:\s+(\d+) kB/m.exec(
            fs.readFileSync(`/proc/${name}/status`, "utf8"),
          )?.[1]
        : undefined;
      table.push({
        pid: Number(name),
        parent: Number(fields[1]),
        name: text.slice(text.indexOf("(") + 1, end),
        resident,
        highest: status === undefined ? resident : Number(status) / 1024,
      });
    } catch {
      // The process ended after the directory was listed.
    }
  }
  return table;
}

function windows(lines: readonly string[]): IProcess[] {
  return lines.flatMap((line) => {
    const match = /^(\d+) (\d+) (\d+) (\d+) (.*)$/.exec(line.trim());
    return match === null
      ? []
      : [
          {
            pid: Number(match[1]),
            parent: Number(match[2]),
            resident: Number(match[3]) / 1_048_576,
            // This one property is in KiB.
            highest: Number(match[4]) / 1024,
            name: match[5]!,
          },
        ];
  });
}

async function run(
  launcher: Variant,
  project: Variant,
  arguments_: readonly string[],
): Promise<IPeak> {
  const started = performance.now();
  const child = spawn(
    process.execPath,
    [
      installation.file(launcher, "ttsc", "lib/launcher/ttsc.js"),
      ...arguments_,
      "-p",
      "tsconfig.json",
    ],
    {
      cwd: installation.project(project, "plain"),
      env: { ...installation.environment(project), GODEBUG: "gctrace=1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const root = child.pid!;
  members = new Set([root]);
  const peak = {
    sum: 0,
    launcherThen: 0,
    compilerThen: 0,
    othersThen: 0,
    launcherOwn: 0,
    compilerOwn: 0,
    tables: 0,
  };
  const isCompiler = (entry: IProcess): boolean =>
    entry.pid !== root && /^tsc(?:\.exe)?$/i.test(entry.name);
  listen = (table) => {
    for (let grown = true; grown; ) {
      grown = false;
      for (const entry of table)
        if (members.has(entry.parent) && !members.has(entry.pid)) {
          members.add(entry.pid);
          grown = true;
        }
    }
    const ours = table.filter((entry) => members.has(entry.pid));
    if (ours.length === 0) return;
    ++peak.tables;
    const add = (keep: (entry: IProcess) => boolean): number =>
      ours.filter(keep).reduce((total, entry) => total + entry.resident, 0);
    const sum = add(() => true);
    for (const entry of ours)
      if (entry.pid === root)
        peak.launcherOwn = Math.max(peak.launcherOwn, entry.highest);
      else if (isCompiler(entry))
        peak.compilerOwn = Math.max(peak.compilerOwn, entry.highest);
    if (sum <= peak.sum) return;
    peak.sum = sum;
    peak.launcherThen = add((entry) => entry.pid === root);
    peak.compilerThen = add(isCompiler);
    peak.othersThen = sum - peak.launcherThen - peak.compilerThen;
  };
  let text = "";
  for (const stream of [child.stdout!, child.stderr!])
    stream.setEncoding("utf8").on("data", (chunk: string) => {
      text += chunk;
    });
  const status = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve(code ?? signal));
  });
  const wall = performance.now() - started;
  listen = undefined;
  if (status !== 0)
    throw new Error(`${launcher} in ${project} ended with ${status}\n${text}`);
  const collections = [
    ...text.matchAll(
      /^gc \d+ @.* (\d+)->(\d+)->(\d+) MB, (\d+) MB goal,.*$/gm,
    ),
  ];
  return {
    ...peak,
    wall,
    collections: collections.length,
    lastGoal: Number(collections.at(-1)?.[4] ?? 0),
    largestHeap: Math.max(
      0,
      ...collections.map((collection) => Number(collection[2])),
    ),
  };
}

/** Mean of paired differences with its standard error. */
function paired(differences: readonly number[]): string {
  const mean = differences.reduce((x, y) => x + y, 0) / differences.length;
  const variance =
    differences.reduce((total, value) => total + (value - mean) ** 2, 0) /
    (differences.length - 1);
  return `${mean.toFixed(2)} (SE ${Math.sqrt(variance / differences.length).toFixed(2)})`;
}

const results = new Map<string, IPeak[]>();
const keyOf = (state: string, launcher: Variant, project: Variant): string =>
  `${state} | ${launcher} | ${project}`;

function print(): void {
  const fields = [
    "sum",
    "launcherThen",
    "compilerThen",
    "othersThen",
    "launcherOwn",
    "compilerOwn",
    "collections",
    "lastGoal",
    "largestHeap",
    "tables",
    "wall",
  ] as const;
  for (const state of STATES) {
    process.stdout.write(`### ${state}, ${process.platform}\n\n`);
    process.stdout.write(
      `| | ${ARMS.map((arm) => `launcher ${arm.launcher}, project ${arm.project}`).join(" | ")} | launcher effect | project effect |\n`,
    );
    process.stdout.write(`| --- |${" --- |".repeat(ARMS.length + 2)}\n`);
    for (const field of fields) {
      const of = (launcher: Variant, project: Variant): number[] =>
        results.get(keyOf(state, launcher, project))!.map((run) => run[field]);
      const cells = ARMS.map((arm) => {
        const { low, median, high } = Report.spread(
          of(arm.launcher, arm.project),
        );
        return `${median.toFixed(1)} [${low.toFixed(1)}, ${high.toFixed(1)}]`;
      });
      const [oldOld, oldNew, newOld, newNew] = ARMS.map((arm) =>
        of(arm.launcher, arm.project),
      ) as [number[], number[], number[], number[]];
      const byLauncher = oldOld.map(
        (value, turn) =>
          (newOld[turn]! - value + newNew[turn]! - oldNew[turn]!) / 2,
      );
      const byProject = oldOld.map(
        (value, turn) =>
          (oldNew[turn]! - value + newNew[turn]! - newOld[turn]!) / 2,
      );
      process.stdout.write(
        `| ${field} | ${cells.join(" | ")} | ${paired(byLauncher)} | ${paired(byProject)} |\n`,
      );
    }
    process.stdout.write("\n");
  }
}

const reader = follow();
try {
  await reader.ready;
  installation.install();
  for (let turn = -1; turn < turns; ++turn) {
    const shift = (turn + ARMS.length) % ARMS.length;
    const order = [...ARMS.slice(shift), ...ARMS.slice(0, shift)];
    for (const { launcher, project } of order) {
      const measure = async (
        state: (typeof STATES)[number],
        arguments_: readonly string[],
      ): Promise<void> => {
        const peak = await run(launcher, project, arguments_);
        if (turn < 0) return;
        const key = keyOf(state, launcher, project);
        results.set(key, [...(results.get(key) ?? []), peak]);
        process.stdout.write(`RUN ${turn} ${key} ${JSON.stringify(peak)}\n`);
      };
      // The launcher keeps the contents of its own modules beside itself.
      const empty = (): void => {
        for (const variant of VARIANTS) installation.empty(variant);
      };
      empty();
      await measure("ttsc --noEmit, empty cache", ["--noEmit"]);
      empty();
      await measure("ttsc, empty cache", []);
      await measure("ttsc, nothing changed", []);
    }
  }
  print();
} finally {
  running = false;
  reader.close();
  installation.dispose();
}
