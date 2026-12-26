import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { realpath } from "../../../../../packages/unplugin/src/core/observer/realpath";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies a poll probes each live link at most once per tick (#3254).
 *
 * 1. Put missing inputs below one, 63, 64 or 65 directory links.
 * 2. Check the counter with two known calls, then count an idle tick.
 * 3. Retarget the last link before the next tick and require its report.
 *
 * @evidence contracts/testing.md#behavioral-verification Captured poll callbacks resolve real directory links. Function coverage counts each observer realpath call, including repeated answers.
 * @evidence contracts/testing.md#independent-expectations Missing leaves have only their linked parent to resolve. The population and the 64-link quota bound the first tick. Only the last link gains an input.
 * @evidence contracts/testing.md#distinguishing-cases Singleton and short rotations expose repeated probes. Exact and over-limit rotations distinguish a bounded cursor from starting over or walking every link.
 * @evidence contracts/testing.md#execution-ownership A fresh worker runs this case with its own links, inspector session, poll and observer. The parent requires its completion receipt and clean exit. The supplied watcher opens no handle.
 */
export async function test_input_observer_limits_link(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsc-link-poll-"));
  const empty = path.join(root, "empty");
  const full = path.join(root, "full");
  fs.mkdirSync(empty);
  fs.mkdirSync(full);
  fs.writeFileSync(path.join(full, "input.ts"), "present");
  const kind = process.platform === "win32" ? "junction" : "dir";
  const links = Array.from({ length: 65 }, (_, i) => path.join(root, `l-${i}`));
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
    for (const link of links) fs.symlinkSync(empty, link, kind);
    const countProbes = async (): Promise<number> => {
      const { result } = await session.post("Profiler.takePreciseCoverage");
      const entries = result
        .filter((script) =>
          script.url.replaceAll("\\", "/").endsWith("/observer/realpath.ts"),
        )
        .flatMap((script) => script.functions)
        .filter((entry) => entry.functionName === "realpath");
      assert.equal(entries.length, 1, "expected one realpath counter");
      return entries[0]!.ranges[0]!.count;
    };
    // A binary coverage record cannot distinguish one call from many.
    realpath(links[0]!);
    realpath(links[0]!);
    assert.equal(await countProbes(), 2, "imprecise realpath counter");
    // Each shorter prefix excludes every link already moved.
    for (const size of [65, 64, 63, 1]) {
      let poll!: () => void;
      const reports: string[] = [];
      const observer = createInputObserver(
        ({ reload }) => reports.push(...reload),
        {
          caseSensitive: () => true,
          watch: () => ({ close() {} }),
          poll(listener) {
            poll = listener;
            return { close() {} };
          },
        },
      );
      const last = links[size - 1]!;
      try {
        observer.open(root, false);
        for (const link of links.slice(0, size))
          observer.replace(link, [{ file: path.join(link, "input.ts") }]);
        await session.post("Profiler.takePreciseCoverage");
        poll();
        const probes = await countProbes();
        const expected = Math.min(size, 64);
        assert.equal(
          probes,
          expected,
          `${size} links received ${probes} realpath probes, expected ${expected}`,
        );
        assert.deepEqual(reports, []);
        fs.unlinkSync(last);
        fs.symlinkSync(full, last, kind);
        poll();
        assert.deepEqual(reports, [last]);
      } finally {
        await observer.dispose();
      }
    }
  } finally {
    try {
      await session.post("Profiler.stopPreciseCoverage");
      await session.post("Profiler.disable");
    } finally {
      session.disconnect();
    }
  }
}
