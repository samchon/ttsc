// Temporary experiment on macOS. What the follower of the benchmark counts for
// a process that returned its memory, beside `ps`, and what following costs a
// command, beside the follower that started `ps` for each table (#2910).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkPerformanceReleaseMemory as Now } from "../TtscBenchmarkPerformanceReleaseMemory.ts";
import { TtscBenchmarkPerformanceReleaseReport as Report } from "../TtscBenchmarkPerformanceReleaseReport.ts";

const [mode, compiler, project] = process.argv.slice(2);
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "returned-"));

const ps = (pid: number): number =>
  Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" })) / 1024;

/** A process that holds 64 MiB and has returned 256 more. */
async function returned(): Promise<void> {
  const source = path.join(directory, "returned.c");
  const program = path.join(directory, "returned");
  fs.writeFileSync(
    source,
    `#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
static char *take(size_t size) {
  char *bytes = mmap(0, size, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0);
  memset(bytes, 1, size);
  return bytes;
}
int main(void) {
  take(64 << 20);
  if (madvise(take(256 << 20), 256 << 20, MADV_FREE_REUSABLE) != 0) return 1;
  if (fork() == 0) take(32 << 20);
  sleep(60);
  return 0;
}
`,
  );
  execFileSync("cc", ["-o", program, source], { stdio: "inherit" });
  const memory = await Now.ready();
  const child = spawn(program);
  memory.follow(child.pid!);
  await sleep(2_000);
  const footprint = await memory.now();
  const { members } = memory as unknown as { members: Map<number, number> };
  const starts = [...members.values()];
  const resident = [...members.keys()].map(ps);
  await memory.stop();
  child.kill();
  process.stdout.write(
    `RETURNED footprint ${footprint.toFixed(1)} MiB, ps ${resident.map((value) => value.toFixed(1)).join(" + ")} MiB, starts ${starts.join(", ")}, system ${os.release()}\n`,
  );
  if (starts.length !== 2) throw new Error("the child is not followed");
  if (!starts.every((start) => Math.abs(start / 1000 - Date.now()) < 60_000))
    throw new Error("a start is not known");
  if (resident[0]! < 300) throw new Error("ps no longer counts what was returned");
  // The two processes share the 64 MiB, and each counts what it wrote.
  if (footprint < 96 || footprint > 170)
    throw new Error("the follower does not count the footprint");
}

type Follower = Pick<Now, "follow" | "stop"> & { taken: number };

/** Time and peak of one compiler run, alone and with each follower. */
async function cost(): Promise<void> {
  const { TtscBenchmarkPerformanceReleaseMemory: Before } = (await import(
    new URL(
      "../TtscBenchmarkPerformanceReleaseMemoryBefore.ts",
      import.meta.url,
    ).href
  )) as { TtscBenchmarkPerformanceReleaseMemory: typeof Now };
  const arms = { alone: undefined, "with ps": Before, "with the reader": Now };
  const walls: Record<string, number[]> = {};
  const peaks: Record<string, number[]> = {};
  const readings: Record<string, number[]> = {};
  for (let turn = -1; turn < 20; ++turn)
    for (const [label, Memory] of Object.entries(arms)) {
      const memory = (await Memory?.ready()) as unknown as Follower | undefined;
      const started = performance.now();
      const child = spawn(compiler!, ["--noEmit", "-p", project!], {
        stdio: "ignore",
      });
      memory?.follow(child.pid!);
      const status = await new Promise((resolve) =>
        child.once("close", resolve),
      );
      const wall = performance.now() - started;
      const taken = memory?.taken;
      const peak = await memory?.stop();
      if (status !== 0) throw new Error(`the compiler ended with ${status}`);
      if (turn < 0) continue;
      (walls[label] ??= []).push(wall);
      if (peak !== undefined) (peaks[label] ??= []).push(peak);
      if (taken !== undefined) (readings[label] ??= []).push(taken);
    }
  for (const [name, lists] of Object.entries({ walls, peaks, readings }))
    for (const [label, list] of Object.entries(lists)) {
      const { low, median, high } = Report.spread(list);
      process.stdout.write(
        `COST ${name}, ${label}: ${median.toFixed(1)} [${low.toFixed(1)}, ${high.toFixed(1)}] n=${list.length}\n`,
      );
    }
}

try {
  await (mode === "cost" ? cost() : returned());
} finally {
  fs.rmSync(directory, { force: true, recursive: true });
}
