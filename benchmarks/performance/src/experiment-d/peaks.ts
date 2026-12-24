// Temporary experiment. Which process holds the peak of a launch in the plain
// project.
//
// `places` asks whether the peak of `ttsc` follows the version of the launcher
// or the project directory. The benchmark compares two launchers in two
// directories, so here each launcher also compiles the project of the other.
//
// `packs` compares 0.41.2 with this checkout, once with the pack of an earlier
// commit and once with its own. Both are the same installation: only the three
// files that the packer writes for itself are exchanged.
import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkConstant } from "../TtscBenchmarkConstant.ts";
import { TtscBenchmarkPerformanceReleaseInstallation as Installation } from "../TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TtscBenchmarkPerformanceReleaseReport as Report } from "../TtscBenchmarkPerformanceReleaseReport.ts";

type Variant = "release" | "candidate";
type Tool = "ttsc" | "ttsx";

/** One process in one table. */
interface IProcess {
  pid: number;
  parent: number;
  name: string;
  /** Resident memory in MiB. */
  resident: number;
  /** Largest resident memory so far in MiB, where the system keeps it. */
  highest: number;
}

/** One way to launch, compared with the others of its mode. */
interface IArm {
  label: string;
  launcher: Variant;
  project: Variant;
  /** The pack that the candidate runs with. */
  pack?: "before" | "after";
}

/** A difference between arms: what each arm counts in it. */
interface IContrast {
  label: string;
  weights: readonly number[];
}

const FIELDS = [
  "sum",
  "launcherThen",
  "compilerThen",
  "othersThen",
  "launcherOwn",
  "compilerOwn",
  "othersOwn",
  "collections",
  "lastGoal",
  "largestHeap",
  "tables",
  "wall",
] as const;

/**
 * What one command held. The others are the program of `ttsx`, or a console
 * host on Windows.
 */
type Peak = Record<(typeof FIELDS)[number], number>;

const [mode, turnsText, before] = process.argv.slice(2);
if (mode !== "places" && mode !== "packs") throw new Error(`no mode ${mode}`);
const turns: number = Number(turnsText ?? 30);
const installation = new Installation();

const VARIANTS: readonly Variant[] = ["release", "candidate"];
const ARMS: readonly IArm[] =
  mode === "places"
    ? VARIANTS.flatMap((launcher) =>
        VARIANTS.map((project) => ({
          label: `launcher ${launcher}, project ${project}`,
          launcher,
          project,
        })),
      )
    : [
        { label: "0.41.2", launcher: "release", project: "release" },
        {
          label: "now, old pack",
          launcher: "candidate",
          project: "candidate",
          pack: "before",
        },
        {
          label: "now",
          launcher: "candidate",
          project: "candidate",
          pack: "after",
        },
      ];
const CONTRASTS: readonly IContrast[] =
  mode === "places"
    ? [
        { label: "by launcher", weights: [-0.5, -0.5, 0.5, 0.5] },
        { label: "by project", weights: [-0.5, 0.5, -0.5, 0.5] },
      ]
    : [
        { label: "now - 0.41.2", weights: [-1, 0, 1] },
        { label: "old pack - 0.41.2", weights: [-1, 1, 0] },
        { label: "now - old pack", weights: [0, -1, 1] },
      ];

let listen: ((table: IProcess[]) => void) | undefined;
let members: Set<number> = new Set();
let running: boolean = true;

/** Reads one table after another until the end of the experiment. */
function follow(): { ready: Promise<void>; close: () => void } {
  if (process.platform !== "win32") {
    const read = process.platform === "linux" ? linux : portable;
    const loop = async (): Promise<void> => {
      while (running) {
        if (listen !== undefined) {
          const table = await read();
          listen?.(table);
        }
        await sleep(5);
      }
    };
    void loop();
    return { ready: Promise.resolve(), close: () => {} };
  }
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
          // The peak of this one system is in KiB.
          listen?.(parse(lines, 1, 1024));
          lines = [];
        } else lines.push(line);
    });
  });
  return { ready, close: () => void child.kill() };
}

async function linux(): Promise<IProcess[]> {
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

/** macOS keeps no peak that `ps` shows, so the highest value seen stands. */
async function portable(): Promise<IProcess[]> {
  const text: string = await new Promise((resolve, reject) => {
    execFile(
      "ps",
      ["-A", "-o", "pid=,ppid=,rss=,rss=,comm="],
      { maxBuffer: 1 << 26 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
  return parse(text.split("\n"), 1024, 1024);
}

function parse(
  lines: readonly string[],
  unit: number,
  peakUnit: number,
): IProcess[] {
  return lines.flatMap((line) => {
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line.trim());
    return match === null
      ? []
      : [
          {
            pid: Number(match[1]),
            parent: Number(match[2]),
            resident: (Number(match[3]) * unit) / 1_048_576,
            highest: (Number(match[4]) * peakUnit) / 1_048_576,
            name: match[5]!,
          },
        ];
  });
}

async function run(
  arm: IArm,
  tool: Tool,
  arguments_: readonly string[],
): Promise<Peak> {
  const started = performance.now();
  const child = spawn(
    process.execPath,
    [
      installation.file(arm.launcher, "ttsc", `lib/launcher/${tool}.js`),
      ...arguments_,
    ],
    {
      cwd: installation.project(arm.project, "plain"),
      env: {
        ...installation.environment(arm.project),
        ...(mode === "places" ? { GODEBUG: "gctrace=1" } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const root = child.pid!;
  members = new Set([root]);
  const peak = Object.fromEntries(FIELDS.map((field) => [field, 0])) as Peak;
  const isCompiler = (entry: IProcess): boolean =>
    entry.pid !== root && /(?:^|\/)tsc(?:\.exe)?$/i.test(entry.name);
  listen = (table) => {
    for (let grown = true; grown; ) {
      grown = false;
      for (const entry of table)
        if (members.has(entry.parent) && !members.has(entry.pid)) {
          members.add(entry.pid);
          grown = true;
        }
    }
    const ours = table.filter(
      (entry) =>
        members.has(entry.pid) && !/(?:^|\/)ps$/.test(entry.name),
    );
    if (ours.length === 0) return;
    ++peak.tables;
    const add = (keep: (entry: IProcess) => boolean): number =>
      ours.filter(keep).reduce((total, entry) => total + entry.resident, 0);
    for (const entry of ours) {
      const own =
        entry.pid === root
          ? "launcherOwn"
          : isCompiler(entry)
            ? "compilerOwn"
            : "othersOwn";
      peak[own] = Math.max(peak[own], entry.highest);
    }
    const sum = add(() => true);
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
  peak.wall = performance.now() - started;
  listen = undefined;
  if (status !== 0)
    throw new Error(`${tool}, ${arm.label} ended with ${status}\n${text}`);
  const collections = [
    ...text.matchAll(
      /^gc \d+ @.* (\d+)->(\d+)->(\d+) MB, (\d+) MB goal,.*$/gm,
    ),
  ];
  peak.collections = collections.length;
  peak.lastGoal = Number(collections.at(-1)?.[4] ?? 0);
  peak.largestHeap = Math.max(
    0,
    ...collections.map((collection) => Number(collection[2])),
  );
  return peak;
}

/** What the packer writes for itself, for each of the two packs. */
const packs: Record<"before" | "after", Map<string, Buffer>> = {
  before: new Map(),
  after: new Map(),
};

/** Packs the installed candidate again, with the packer of an earlier commit. */
function repack(commit: string): void {
  const files = ["lib/contents.js", "lib/pack.js", "lib/pack.txt"];
  const installed = installation.file("candidate", "ttsc", "");
  const scratch = path.join(installation.root, "repacked");
  fs.cpSync(installed, scratch, { recursive: true });
  // The packer needs its parser, which it finds beside its own file.
  const packer = path.join(
    TtscBenchmarkConstant.REPOSITORY_ROOT,
    "packages/ttsc/build/pack-before.cjs",
  );
  fs.writeFileSync(
    packer,
    execFileSync("git", ["show", `${commit}:packages/ttsc/build/pack.cjs`], {
      cwd: TtscBenchmarkConstant.REPOSITORY_ROOT,
    }),
  );
  const { ENTRIES, pack } = createRequire(import.meta.url)(packer) as {
    ENTRIES: readonly string[];
    pack(
      root: string,
      entries: readonly string[],
      companions: readonly string[],
    ): void;
  };
  for (const entry of ENTRIES) {
    const file = path.join(scratch, entry);
    const text = fs.readFileSync(file, "utf8");
    const plain = text.replace(/ require = require\("[^"]+"\)\(__filename\);/, "");
    if (plain === text) throw new Error(`${entry} reads no pack`);
    fs.writeFileSync(file, plain);
  }
  pack(scratch, ENTRIES, [
    "driver/resolutioninputs/recorder.cjs",
    "internal/pnpm-workspace.cjs",
  ]);
  for (const file of files) {
    packs.before.set(file, fs.readFileSync(path.join(scratch, file)));
    packs.after.set(file, fs.readFileSync(path.join(installed, file)));
  }
  if (packs.before.get(files[2]!)!.equals(packs.after.get(files[2]!)!))
    throw new Error("both packs are the same");
  if (!packs.before.get(files[0]!)!.includes("digestFile = (file) =>"))
    throw new Error(`${commit} already has the repair`);
  fs.rmSync(packer);
  fs.rmSync(scratch, { recursive: true });
}

function usePack(arm: IArm): void {
  if (arm.pack === undefined) return;
  for (const [file, content] of packs[arm.pack])
    fs.writeFileSync(
      installation.file(arm.launcher, "ttsc", file),
      content,
    );
}

/** Mean of paired differences with its standard error. */
function paired(differences: readonly number[]): string {
  const mean = differences.reduce((x, y) => x + y, 0) / differences.length;
  const variance =
    differences.reduce((total, value) => total + (value - mean) ** 2, 0) /
    (differences.length - 1);
  return `${mean.toFixed(2)} (SE ${Math.sqrt(variance / differences.length).toFixed(2)})`;
}

/** The runs of each state, by arm. */
const results = new Map<string, Map<IArm, Peak[]>>();

function print(): void {
  for (const [state, runs] of results) {
    const count = runs.get(ARMS[0]!)!.length;
    process.stdout.write(`### ${state}, ${process.platform}, n=${count}\n\n`);
    process.stdout.write(
      `| | ${[...ARMS, ...CONTRASTS].map(({ label }) => label).join(" | ")} |\n`,
    );
    process.stdout.write(
      `| --- |${" --- |".repeat(ARMS.length + CONTRASTS.length)}\n`,
    );
    for (const field of FIELDS) {
      const values = ARMS.map((arm) =>
        runs.get(arm)!.map((peak) => peak[field]),
      );
      const cells = values.map((list) => {
        const { low, median, high } = Report.spread(list);
        return `${median.toFixed(1)} [${low.toFixed(1)}, ${high.toFixed(1)}]`;
      });
      const differences = CONTRASTS.map(({ weights }) =>
        paired(
          values[0]!.map((_, index) =>
            weights.reduce(
              (total, weight, arm) => total + weight * values[arm]![index]!,
              0,
            ),
          ),
        ),
      );
      process.stdout.write(
        `| ${field} | ${[...cells, ...differences].join(" | ")} |\n`,
      );
    }
    process.stdout.write("\n");
  }
}

const reader = follow();
try {
  await reader.ready;
  installation.install();
  if (mode === "packs") {
    if (before === undefined) throw new Error("no commit to compare with");
    repack(before);
  }
  for (let turn = -1; turn < turns; ++turn) {
    const shift = (turn + ARMS.length) % ARMS.length;
    for (const arm of [...ARMS.slice(shift), ...ARMS.slice(0, shift)]) {
      const measure = async (
        state: string,
        tool: Tool,
        arguments_: readonly string[],
      ): Promise<void> => {
        const peak = await run(arm, tool, arguments_);
        if (turn < 0) return;
        const runs = results.get(state) ?? new Map<IArm, Peak[]>();
        results.set(state, runs);
        runs.set(arm, [...(runs.get(arm) ?? []), peak]);
        process.stdout.write(
          `RUN ${turn} ${state} | ${arm.label} ${JSON.stringify(peak)}\n`,
        );
      };
      // The launcher keeps the contents of its own modules beside itself.
      const empty = (): void => {
        for (const variant of VARIANTS) installation.empty(variant);
      };
      const project = ["-p", "tsconfig.json"];
      usePack(arm);
      empty();
      await measure("ttsc --noEmit, empty cache", "ttsc", [
        "--noEmit",
        ...project,
      ]);
      empty();
      await measure("ttsc, empty cache", "ttsc", project);
      await measure("ttsc, nothing changed", "ttsc", project);
      if (mode === "places") continue;
      empty();
      await measure("ttsx, empty cache", "ttsx", ["src/entry.ts"]);
      for (let again = 0; again < 3; ++again)
        await measure("ttsx, nothing changed", "ttsx", ["src/entry.ts"]);
    }
  }
  print();
} finally {
  running = false;
  reader.close();
  installation.dispose();
}
