// Temporary experiment. What one start of the launcher takes with the pack as it
// was at a commit and with the pack of the checkout, from the same modules.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [commit, turnsText] = process.argv.slice(2);
const turns = Number(turnsText);
const repository = process.cwd();
const source = path.join(repository, "packages/ttsc");
const packer = path.join(source, "build/pack.cjs");
const root = fs.realpathSync.native(
  fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "starts-")),
);

const command = (line) => {
  const child = spawnSync(line, {
    cwd: repository,
    encoding: "utf8",
    maxBuffer: 1 << 26,
    shell: true,
  });
  if (child.status !== 0)
    throw new Error(`${line}\n${child.stdout}\n${child.stderr}`);
  return child.stdout;
};

const current = fs.readFileSync(packer, "utf8");
const packers = {
  before: command(`git show ${commit}:packages/ttsc/build/pack.cjs`),
  after: current,
};
for (const [variant, text] of Object.entries(packers)) {
  const target = path.join(root, variant, "node_modules/ttsc");
  fs.rmSync(path.join(source, "lib"), { recursive: true });
  command("pnpm --filter ttsc exec tsc");
  fs.writeFileSync(packer, text);
  command("node packages/ttsc/build/pack.cjs");
  for (const file of [
    "package.json",
    // Marks the root of the package for the launcher.
    "go.mod",
    "lib",
    "driver/resolutioninputs/recorder.cjs",
    "internal/pnpm-workspace.cjs",
  ])
    fs.cpSync(path.join(source, file), path.join(target, file), {
      recursive: true,
    });
  fs.symlinkSync(
    path.join(source, "node_modules"),
    path.join(target, "node_modules"),
    "junction",
  );
}
fs.writeFileSync(packer, current);

// Reports what the process held when it ends.
const probe = path.join(root, "probe.cjs");
fs.writeFileSync(
  probe,
  `process.on("exit", () => {
  const heap = require("node:v8").getHeapStatistics();
  const { rss, external, arrayBuffers } = process.memoryUsage();
  require("node:fs").writeSync(2, "HELD " + JSON.stringify({
    "largest resident MiB": process.resourceUsage().maxRSS / 1024,
    "resident MiB": rss / 1048576,
    "heap MiB": heap.total_heap_size / 1048576,
    "heap used MiB": heap.used_heap_size / 1048576,
    "external MiB": external / 1048576,
    "buffers MiB": arrayBuffers / 1048576,
  }) + "\\n");
});
`,
);

const values = { before: {}, after: {} };
const start = (variant, flags) => {
  const started = performance.now();
  const child = spawnSync(
    process.execPath,
    [
      ...flags,
      path.join(root, variant, "node_modules/ttsc/lib/launcher/ttsc.js"),
      "--version",
    ],
    { cwd: source, encoding: "utf8" },
  );
  const wall = performance.now() - started;
  if (child.status !== 0) throw new Error(child.stderr);
  return { wall, text: child.stderr };
};
// A start keeps no content of a file that changed within the last two seconds,
// so a later start would read the files of the last copy again.
await sleep(3_000);
for (let turn = -3; turn < turns; ++turn)
  for (const variant of turn % 2 === 0
    ? ["before", "after"]
    : ["after", "before"]) {
    // Without its record, a start reads the separate file of each module.
    fs.rmSync(path.join(root, variant, "node_modules/.cache"), {
      force: true,
      recursive: true,
    });
    const { wall: first } = start(variant, []);
    // The probe takes time of its own, so the time comes from another start.
    const { wall } = start(variant, []);
    const held = JSON.parse(
      /^HELD (.*)$/m.exec(start(variant, ["--require", probe]).text)[1],
    );
    if (turn < 0) continue;
    for (const [name, value] of Object.entries({
      "first start ms": first,
      "later start ms": wall,
      ...held,
    }))
      (values[variant][name] ??= []).push(value);
  }

const middle = (list) => {
  const sorted = [...list].sort((x, y) => x - y);
  const at = (part) => sorted[Math.round((sorted.length - 1) * part)];
  return `${at(0.5).toFixed(2)} [${at(0.25).toFixed(2)}, ${at(0.75).toFixed(2)}]`;
};
console.log(`### ttsc --version, ${process.platform}, n=${turns}\n`);
console.log("| | before | after | paired difference |\n| --- | --- | --- | --- |");
for (const [name, before] of Object.entries(values.before)) {
  const after = values.after[name];
  const differences = after.map((value, turn) => value - before[turn]);
  const mean = differences.reduce((x, y) => x + y) / turns;
  const error = Math.sqrt(
    differences.reduce((total, value) => total + (value - mean) ** 2, 0) /
      (turns - 1) /
      turns,
  );
  console.log(
    `| ${name} | ${middle(before)} | ${middle(after)} | ${mean.toFixed(2)} (SE ${error.toFixed(2)}) |`,
  );
}
fs.rmSync(root, { force: true, recursive: true });
