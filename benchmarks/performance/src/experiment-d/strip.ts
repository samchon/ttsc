// Temporary experiment. Which process and which change raised the peak of
// `ttsx` with the strip plugin and nothing changed on Linux (#2896).
//
// The candidate runs with the `lib` of several states of the launcher, all in
// one installation: only the directory `lib` is exchanged. A turn does what the
// benchmark does: an empty cache, one run, and the run with nothing changed.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkPerformanceReleaseInstallation as Installation } from "../TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TtscBenchmarkPerformanceReleaseReport as Report } from "../TtscBenchmarkPerformanceReleaseReport.ts";

interface IArm {
  label: string;
  variant: "release" | "candidate";
  /** The state of the launcher that the candidate runs with. */
  lib?: string;
}

interface IContrast {
  label: string;
  weights: readonly number[];
}

const FIELDS = [
  "sum",
  "sumEvery20",
  "launcherThen",
  "othersThen",
  "launcherOwn",
  "launcherAnonymous",
  "othersOwn",
  "scavenges",
  "markCompacts",
  "firstChild",
  "wall",
  "tables",
] as const;
type Peak = Record<(typeof FIELDS)[number], number>;

const [libraries, turnsText, tracedText] = process.argv.slice(2);
if (libraries === undefined) throw new Error("no directory of libraries");
const turns: number = Number(turnsText ?? 30);
const traced: number = Number(tracedText ?? 10);

const ARMS: readonly IArm[] = [
  { label: "0.41.2", variant: "release" },
  { label: "before", variant: "candidate", lib: "before" },
  { label: "now, old pack", variant: "candidate", lib: "pack" },
  { label: "now, old paths", variant: "candidate", lib: "paths" },
  { label: "now", variant: "candidate", lib: "now" },
];
const CONTRASTS: readonly IContrast[] = [
  { label: "now - 0.41.2", weights: [-1, 0, 0, 0, 1] },
  { label: "now - before", weights: [0, -1, 0, 0, 1] },
  { label: "by the pack", weights: [0, 0, -1, 0, 1] },
  { label: "by the paths", weights: [0, 0, 0, -1, 1] },
];

const installation = new Installation();
const package_ = (): string => installation.file("candidate", "ttsc", "");
const shelf = (name: string): string =>
  path.join(installation.root, `lib-${name}`);
let current: string | undefined;

function use(lib: string | undefined): void {
  if (lib === undefined || lib === current) return;
  const place = path.join(package_(), "lib");
  if (current !== undefined) fs.renameSync(place, shelf(current));
  fs.renameSync(shelf(lib), place);
  current = lib;
}

interface IRow {
  pid: number;
  parent: number;
  resident: number;
}

function table(): IRow[] {
  return fs.readdirSync("/proc").flatMap((name) => {
    if (!/^\d+$/.test(name)) return [];
    try {
      const text = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
      return [
        {
          pid: Number(name),
          parent: Number(fields[1]),
          resident: (Number(fields[21]) * 4096) / 1_048_576,
        },
      ];
    } catch {
      return [];
    }
  });
}

function status(pid: number): { highest: number; anonymous: number } {
  try {
    const text = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const read = (name: string): number =>
      Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1] ?? 0) /
      1024;
    return { highest: read("VmHWM"), anonymous: read("RssAnon") };
  } catch {
    return { highest: 0, anonymous: 0 };
  }
}

async function run(
  arm: IArm,
  trace: boolean,
): Promise<{ peak: Peak; text: string }> {
  const peak = Object.fromEntries(FIELDS.map((field) => [field, 0])) as Peak;
  const started = performance.now();
  const child = spawn(
    process.execPath,
    [
      ...(trace ? ["--trace-gc"] : []),
      installation.file(arm.variant, "ttsc", "lib/launcher/ttsx.js"),
      "src/entry.ts",
    ],
    {
      cwd: installation.project(arm.variant, "strip"),
      env: installation.environment(arm.variant),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const root = child.pid!;
  let text = "";
  for (const stream of [child.stdout!, child.stderr!])
    stream.setEncoding("utf8").on("data", (chunk: string) => {
      text += chunk;
    });
  let ended = false;
  const end = new Promise<number | string | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      ended = true;
      resolve(code ?? signal);
    });
  });
  const members = new Set([root]);
  let every20 = -Infinity;
  while (!ended) {
    const rows = table();
    for (let grown = true; grown; ) {
      grown = false;
      for (const row of rows)
        if (members.has(row.parent) && !members.has(row.pid)) {
          members.add(row.pid);
          grown = true;
          if (peak.firstChild === 0)
            peak.firstChild = performance.now() - started;
        }
    }
    const ours = rows.filter((row) => members.has(row.pid));
    const launcher = ours.find((row) => row.pid === root)?.resident ?? 0;
    const sum = ours.reduce((total, row) => total + row.resident, 0);
    ++peak.tables;
    if (sum > peak.sum) {
      peak.sum = sum;
      peak.launcherThen = launcher;
      peak.othersThen = sum - launcher;
    }
    // What the benchmark's follower would have seen.
    if (performance.now() - every20 >= 20) {
      every20 = performance.now();
      peak.sumEvery20 = Math.max(peak.sumEvery20, sum);
    }
    for (const row of ours) {
      const { highest, anonymous } = status(row.pid);
      if (row.pid === root) {
        peak.launcherOwn = Math.max(peak.launcherOwn, highest);
        peak.launcherAnonymous = Math.max(peak.launcherAnonymous, anonymous);
      } else peak.othersOwn = Math.max(peak.othersOwn, highest);
    }
    await sleep(2);
  }
  const code = await end;
  peak.wall = performance.now() - started;
  if (code !== 0 || !text.includes("RESULT {}"))
    throw new Error(`${arm.label} ended with ${code}\n${text}`);
  peak.scavenges = [...text.matchAll(/: Scavenge /g)].length;
  peak.markCompacts = [...text.matchAll(/: Mark-Compact /g)].length;
  return { peak, text };
}

/** Mean of paired differences with its standard error. */
function paired(differences: readonly number[]): string {
  const mean = differences.reduce((x, y) => x + y, 0) / differences.length;
  const variance =
    differences.reduce((total, value) => total + (value - mean) ** 2, 0) /
    (differences.length - 1);
  return `${mean.toFixed(2)} (SE ${Math.sqrt(variance / differences.length).toFixed(2)})`;
}

const results = new Map<string, Map<IArm, Peak[]>>();

function print(): void {
  for (const [state, runs] of results) {
    process.stdout.write(
      `### ttsx, strip, ${state}, n=${runs.get(ARMS[0]!)!.length}\n\n`,
    );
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

try {
  installation.install();
  for (const { lib } of ARMS)
    if (lib !== undefined)
      fs.cpSync(path.join(libraries, `lib-${lib}`), shelf(lib), {
        recursive: true,
      });
  fs.rmSync(path.join(package_(), "lib"), { recursive: true });
  // The launcher keeps no digest of a file that is younger.
  await sleep(3_000);
  use("now");
  await installation.prepare("strip");
  for (let turn = -1; turn < turns + traced; ++turn) {
    const shift = (turn + ARMS.length) % ARMS.length;
    for (const arm of [...ARMS.slice(shift), ...ARMS.slice(0, shift)]) {
      use(arm.lib);
      installation.empty(arm.variant);
      await run(arm, false);
      const trace = turn >= turns;
      for (const state of ["right after the first run", "again"]) {
        const { peak, text } = await run(arm, trace);
        if (turn < 0) continue;
        const name = trace ? `${state}, traced` : state;
        const runs = results.get(name) ?? new Map<IArm, Peak[]>();
        results.set(name, runs);
        runs.set(arm, [...(runs.get(arm) ?? []), peak]);
        process.stdout.write(
          `RUN ${turn} ${name} | ${arm.label} ${JSON.stringify(peak)}\n`,
        );
        if (turn === turns) process.stdout.write(`TRACE ${arm.label}\n${text}`);
      }
    }
  }
  print();
} finally {
  installation.dispose();
}
