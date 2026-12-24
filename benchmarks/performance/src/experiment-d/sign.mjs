// Temporary experiment. What a thread that only renews a file's time costs the
// process that starts it and then blocks, for several ways to start it.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";

const BODY = [
  'const fs = process.getBuiltinModule("node:fs");',
  'const { workerData } = process.getBuiltinModule("node:worker_threads");',
  "const state = new Int32Array(workerData.control);",
  "do {",
  "  try {",
  "    const now = new Date();",
  "    fs.lutimesSync(workerData.file, now, now);",
  "  } catch {}",
  '} while (Atomics.wait(state, 0, 0, workerData.interval) === "timed-out");',
].join("\n");
const limits = (old, young, stack) => ({
  resourceLimits: {
    maxOldGenerationSizeMb: old,
    maxYoungGenerationSizeMb: young,
    ...(stack === undefined ? {} : { stackSizeMb: stack }),
  },
});
const WAYS = {
  none: undefined,
  now: {},
  "old 16, young 1": limits(16, 1),
  "old 8, young 1": limits(8, 1),
  "old 4, young 1": limits(4, 1),
  "old 8, young 1, stack 1": limits(8, 1, 1),
  "code range 1": { resourceLimits: { codeRangeSizeMb: 1 } },
  "shared environment": { env: SHARE_ENV },
  "no descriptor list": { trackUnmanagedFds: false },
  "from a file": { eval: false },
  "from a file, old 8, young 1, stack 1": { eval: false, ...limits(8, 1, 1) },
};

const [name, file] = process.argv.slice(2);
if (name === undefined) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sign-"));
  const signs = path.join(directory, "signs");
  fs.writeFileSync(signs, "signs\n");
  fs.writeFileSync(path.join(directory, "body.cjs"), BODY);
  const rows = Object.fromEntries(
    Object.keys(WAYS).map((way) => [way, { mib: [], ms: [], errors: 0 }]),
  );
  for (let turn = 0; turn < 21; ++turn)
    for (const way of Object.keys(WAYS)) {
      const child = spawnSync(
        process.execPath,
        [import.meta.filename, way, signs],
        { encoding: "utf8" },
      );
      if (child.status !== 0) {
        ++rows[way].errors;
        if (rows[way].errors === 1) console.log(way, child.stderr);
        continue;
      }
      const { mib, ms, renewed } = JSON.parse(child.stdout);
      if (!renewed) ++rows[way].errors;
      rows[way].mib.push(mib);
      rows[way].ms.push(ms);
    }
  const spread = (values) => {
    const sorted = values.toSorted((x, y) => x - y);
    const at = (part) => sorted[Math.floor((sorted.length - 1) * part)];
    return sorted.length === 0
      ? "none"
      : `${at(0.5).toFixed(2)} [${at(0.25).toFixed(2)}, ${at(0.75).toFixed(2)}] n${sorted.length}`;
  };
  for (const [way, row] of Object.entries(rows))
    console.log(
      `SIGN | ${process.platform} | ${way} | grown MiB ${spread(row.mib)} | start ms ${spread(row.ms)} | failed ${row.errors}`,
    );
  fs.rmSync(directory, { force: true, recursive: true });
} else {
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(sleeper, 0, 0, 50);
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(file, past, past);
  const before = process.memoryUsage().rss;
  const started = performance.now();
  const way = WAYS[name];
  if (way !== undefined) {
    const options = {
      eval: true,
      execArgv: [],
      env: {},
      workerData: {
        control: new SharedArrayBuffer(4),
        file,
        interval: 5_000,
      },
      ...way,
    };
    const worker = new Worker(
      options.eval ? BODY : path.join(path.dirname(file), "body.cjs"),
      options,
    );
    worker.on("error", (error) => {
      console.error(error);
      process.exit(1);
    });
    worker.unref();
  }
  const ms = performance.now() - started;
  Atomics.wait(sleeper, 0, 0, 400);
  const mib = (process.memoryUsage().rss - before) / 1_048_576;
  const renewed =
    way === undefined || fs.statSync(file).mtimeMs > Date.now() - 30_000;
  console.log(JSON.stringify({ mib, ms, renewed }));
  process.exit(0);
}
