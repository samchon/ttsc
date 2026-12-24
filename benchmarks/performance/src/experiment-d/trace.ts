// Temporary experiment. Looks inside the processes of both versions.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkConstant } from "../TtscBenchmarkConstant.ts";
import { TtscBenchmarkPerformanceReleaseInstallation as Installation } from "../TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TtscBenchmarkPerformanceReleaseReport as Report } from "../TtscBenchmarkPerformanceReleaseReport.ts";
import { describeHeap } from "./describeHeap.ts";

type Variant = "release" | "candidate";

const [mode, turnsText] = process.argv.slice(2);
const turns: number = Number(turnsText ?? 15);
const installation = new Installation();
const scratch: string = path.join(installation.root, "trace");

class Table {
  private readonly cells = new Map<string, Record<Variant, number[]>>();

  add(name: string, variant: Variant, value: number): void {
    let cell = this.cells.get(name);
    if (cell === undefined)
      this.cells.set(name, (cell = { release: [], candidate: [] }));
    cell[variant].push(value);
  }

  print(
    title: string,
    keep: (before: number, after: number) => boolean = () => true,
    count?: number,
  ): void {
    const show = (values: number[]): string => {
      if (values.length === 0) return "none";
      const { low, median, high } = Report.spread(values);
      return `${median.toFixed(2)} [${low.toFixed(2)}, ${high.toFixed(2)}] n${values.length}`;
    };
    process.stdout.write(
      `### ${title}\n\n| | 0.41.2 | now | diff |\n| --- | --- | --- | --- |\n`,
    );
    for (const [name, cell] of this.cells) {
      if (count !== undefined)
        for (const values of Object.values(cell))
          while (values.length < count) values.push(0);
      if (cell.release.length === 0 || cell.candidate.length === 0) {
        process.stdout.write(
          `| ${name} | ${show(cell.release)} | ${show(cell.candidate)} | |\n`,
        );
        continue;
      }
      const before = Report.spread(cell.release).median;
      const after = Report.spread(cell.candidate).median;
      if (keep(before, after))
        process.stdout.write(
          `| ${name} | ${show(cell.release)} | ${show(cell.candidate)} | ${(after - before).toFixed(2)} |\n`,
        );
    }
    process.stdout.write("\n");
  }
}

const order = (turn: number): Variant[] =>
  turn % 2 === 0 ? ["release", "candidate"] : ["candidate", "release"];

function run(
  variant: Variant,
  kind: "plain" | "strip",
  arguments_: readonly string[],
  extra: NodeJS.ProcessEnv = {},
): string {
  const child = spawnSync(process.execPath, arguments_, {
    cwd: installation.project(variant, kind),
    encoding: "utf8",
    env: { ...installation.environment(variant), ...extra },
    maxBuffer: 1 << 28,
  });
  if (child.status !== 0)
    throw new Error(
      `${variant} ${arguments_.join(" ")} ended with ${child.status ?? child.signal}\n${child.stdout}\n${child.stderr}`,
    );
  return child.stdout;
}

/** Starts each command in the three states of the `launch` lane. */
function states(
  names: readonly ("ttsc --noEmit" | "ttsc" | "ttsx")[],
  task: (props: {
    turn: number;
    variant: Variant;
    key: string;
    launcher: string;
    arguments_: string[];
  }) => void,
): void {
  for (let turn = -1; turn < turns; ++turn)
    for (const variant of order(turn))
      for (const name of names) {
        const ttsx = name === "ttsx";
        const launcher = installation.file(
          variant,
          "ttsc",
          `lib/launcher/${ttsx ? "ttsx" : "ttsc"}.js`,
        );
        const arguments_ = ttsx
          ? ["src/entry.ts"]
          : [
              ...(name === "ttsc" ? [] : ["--noEmit"]),
              "-p",
              "tsconfig.json",
            ];
        const start = (state: string): void =>
          task({
            turn,
            variant,
            key: `${name}, ${state}`,
            launcher,
            arguments_,
          });
        installation.empty(variant);
        start("empty cache");
        start("nothing changed");
        const file = path.join(
          installation.project(variant, "plain"),
          Installation.EDITED,
        );
        const original = fs.readFileSync(file, "utf8");
        fs.writeFileSync(file, original + Installation.addition(1));
        try {
          start("one file edited");
        } finally {
          fs.writeFileSync(file, original);
        }
      }
}

/** Memory and time of the launcher whenever it starts or joins a process. */
function inside(): void {
  const table = new Table();
  const file = path.join(scratch, "marks.json");
  states(["ttsc --noEmit", "ttsc", "ttsx"], (props) => {
    run(props.variant, "plain", [
      path.join(import.meta.dirname, "mark.cjs"),
      file,
      props.launcher,
      ...props.arguments_,
    ]);
    if (props.turn < 0) return;
    for (const mark of JSON.parse(fs.readFileSync(file, "utf8")))
      for (const [what, value] of Object.entries(mark.values))
        table.add(
          `${props.key}: ${mark.name}: ${what}`,
          props.variant,
          value as number,
        );
  });
  table.print(`Inside the launcher, ${process.platform}`);
}

/** Where the launcher of `ttsx` spends its time. */
function cpu(): void {
  const inclusive = new Table();
  const directory = path.join(scratch, "cpu");
  states(["ttsx"], (props) => {
    fs.rmSync(directory, { force: true, recursive: true });
    run(props.variant, "plain", [
      "--cpu-prof",
      "--cpu-prof-interval=200",
      `--cpu-prof-dir=${directory}`,
      props.launcher,
      ...props.arguments_,
    ]);
    if (props.turn < 0) return;
    const parts: Record<string, number> = {};
    for (const name of fs.readdirSync(directory))
      addProfile(
        JSON.parse(fs.readFileSync(path.join(directory, name), "utf8")),
        parts,
      );
    for (const [name, value] of Object.entries(parts))
      inclusive.add(`${props.key}: ${name}`, props.variant, value);
  });
  inclusive.print(
    `Functions of the ttsx launcher, inclusive ms, ${process.platform}`,
    (before, after) => Math.max(before, after) >= 2,
    turns,
  );
}

function addProfile(profile: any, parts: Record<string, number>): void {
  const nodes = new Map<number, any>(
    profile.nodes.map((node: any) => [node.id, { ...node, self: 0 }]),
  );
  profile.samples.forEach((id: number, index: number) => {
    nodes.get(id).self += profile.timeDeltas[index] / 1000;
  });
  const visit = (node: any, above: readonly string[]): void => {
    const { functionName, url } = node.callFrame;
    const name = `${functionName || "(anonymous)"} ${path.basename(url)}`;
    const names = above.includes(name) ? above : [...above, name];
    for (const each of names) parts[each] = (parts[each] ?? 0) + node.self;
    for (const child of node.children ?? []) visit(nodes.get(child), names);
  };
  visit(nodes.get(profile.nodes[0].id), []);
}

/** What the JavaScript of Metro's two processes still holds. */
async function heap(): Promise<void> {
  await installation.prepare("strip");
  const preload = path.join(import.meta.dirname, "snapshot.cjs");
  for (let turn = 0; turn < turns; ++turn)
    for (const variant of order(turn)) {
      installation.empty(variant);
      for (const state of ["empty cache", "nothing changed"]) {
        const directory = path.join(scratch, `${variant}-${turn}-${state}`);
        fs.mkdirSync(directory, { recursive: true });
        run(
          variant,
          "strip",
          [
            path.join(
              import.meta.dirname,
              "../executable/release-host.ts",
            ),
            "metro",
            path.join(
              installation.project(variant, "strip"),
              Installation.EDITED,
            ),
            path.join(
              TtscBenchmarkConstant.REPOSITORY_ROOT,
              "tests/test-e2e/package.json",
            ),
            installation.file(variant, "", ""),
            "",
          ],
          {
            NODE_OPTIONS: `--require ${JSON.stringify(preload.replaceAll("\\", "/"))}`,
            TTSC_PROBE_SNAPSHOTS: directory,
          },
        );
        for (const name of fs.readdirSync(directory).sort())
          if (name.endsWith(".json"))
            process.stdout.write(
              `MEMORY ${variant} ${turn} ${state} ${name} ${fs.readFileSync(path.join(directory, name), "utf8")}\n`,
            );
      }
    }
  for (const role of ["metro", "worker"]) {
    const [before, after] = (["release", "candidate"] as const).map((variant) =>
      describeHeap(
        path.join(scratch, `${variant}-0-nothing changed`, `${role}.heapsnapshot`),
      ),
    ) as [ReturnType<typeof describeHeap>, ReturnType<typeof describeHeap>];
    process.stdout.write(`### Heap of ${role}\n\n`);
    const names = new Set([...before.sizes.keys(), ...after.sizes.keys()]);
    const rows = [...names]
      .map((name) => ({
        name,
        before: before.sizes.get(name) ?? { bytes: 0, count: 0 },
        after: after.sizes.get(name) ?? { bytes: 0, count: 0 },
      }))
      .sort(
        (x, y) =>
          Math.abs(y.after.bytes - y.before.bytes) -
          Math.abs(x.after.bytes - x.before.bytes),
      )
      .slice(0, 60);
    for (const row of rows)
      process.stdout.write(
        `KIND ${((row.after.bytes - row.before.bytes) / 1024).toFixed(0)} KiB | ${(row.before.bytes / 1024).toFixed(0)} in ${row.before.count} | ${(row.after.bytes / 1024).toFixed(0)} in ${row.after.count} | ${row.name}\n`,
      );
    for (const [variant, tree] of [
      ["release", before.tree],
      ["candidate", after.tree],
    ] as const)
      process.stdout.write(`TREE ${variant} ${role}\n${tree.join("\n")}\n`);
  }
}

try {
  installation.install();
  fs.mkdirSync(scratch, { recursive: true });
  if (mode === "inside") inside();
  else if (mode === "cpu") cpu();
  else if (mode === "heap") await heap();
  else throw new Error(`no mode ${mode}`);
} finally {
  installation.dispose();
}
