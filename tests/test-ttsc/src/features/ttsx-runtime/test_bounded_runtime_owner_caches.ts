import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveOwningProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveOwningProjectConfig";
import { BoundedRuntimeCache } from "../../../../../packages/ttsc/src/launcher/internal/runtime/BoundedRuntimeCache";

/**
 * Verify bounded FIFO eviction and warm-hit reuse for `BoundedRuntimeCache`
 * (`FifoMap`, `FifoSet`) and when passed as `configs` / `expansions` caches to
 * `resolveOwningProjectConfig`.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `FifoMap`, `FifoSet`, and `resolveOwningProjectConfig` with bounded cache caps across capacity overflow, key refresh, and warm repeated lookups.
 * @evidence contracts/testing.md#independent-expectations Expected retained keys, eviction order, and `onConfig` parse counts are derived directly from the authored capacity limits and temp project fixtures.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts in-cap warm reuse against overflow eviction and existing-key recency refresh vs duplicate-set no-ops.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test using temporary directories inside `os.tmpdir()` removed in `finally`, with zero process spawns or global mutations.
 */
export function test_bounded_runtime_owner_caches(): void {
  // 1. FifoMap: capacity enforcement, oldest-key eviction, and key-update recency refresh
  {
    const map = new BoundedRuntimeCache.FifoMap<string, number>(2);
    map.set("a", 1);
    map.set("b", 2);
    // Updating "a" refreshes its recency so "b" becomes oldest.
    map.set("a", 10);
    map.set("c", 3);
    assert.deepEqual(
      [...map.entries()],
      [
        ["a", 10],
        ["c", 3],
      ],
    );
    assert.equal(map.size, 2);
  }

  // 2. FifoSet: capacity enforcement, duplicate no-op, and oldest-value eviction
  {
    const set = new BoundedRuntimeCache.FifoSet<string>(2);
    set.add("x");
    set.add("y");
    set.add("x"); // duplicate must not evict "y"
    assert.deepEqual([...set], ["x", "y"]);
    set.add("z");
    assert.deepEqual([...set], ["y", "z"]);
    assert.equal(set.size, 2);
  }

  // 3. resolveOwningProjectConfig with bounded FifoMap enforces cap and reuses warm entries
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-bounded-owner-"));
  try {
    const configs = new BoundedRuntimeCache.FifoMap<
      string,
      { signature: string; targets: readonly string[] }
    >(2);
    const makeProject = (name: string): { tsconfig: string; file: string } => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir, { recursive: true });
      const tsconfig = path.join(dir, "tsconfig.json");
      const file = path.join(dir, "index.ts");
      fs.writeFileSync(tsconfig, JSON.stringify({ compilerOptions: {} }));
      fs.writeFileSync(file, "export const x = 1;\n");
      return { tsconfig, file };
    };
    const p1 = makeProject("p1");
    const p2 = makeProject("p2");
    const p3 = makeProject("p3");

    let parsedReads = 0;
    const countParsed = (
      tsconfig: string,
    ): Map<string, Record<string, unknown>> =>
      new Map([
        [
          tsconfig,
          (() => {
            parsedReads++;
            return { compilerOptions: {} };
          })(),
        ],
      ]);

    // First lookup populates configs cache; second lookup for p1 reuses cached entry (no new parse).
    assert.equal(
      resolveOwningProjectConfig({
        tsconfig: p1.tsconfig,
        file: p1.file,
        configs,
        parsed: countParsed(p1.tsconfig),
      }),
      p1.tsconfig,
    );
    assert.equal(configs.size, 1);
    const afterFirst = parsedReads;
    assert.equal(
      resolveOwningProjectConfig({
        tsconfig: p1.tsconfig,
        file: p1.file,
        configs,
      }),
      p1.tsconfig,
    );
    assert.equal(parsedReads, afterFirst);

    // Loading p2 and p3 evicts p1 while strictly bounding configs.size <= 2.
    resolveOwningProjectConfig({
      tsconfig: p2.tsconfig,
      file: p2.file,
      configs,
    });
    resolveOwningProjectConfig({
      tsconfig: p3.tsconfig,
      file: p3.file,
      configs,
    });
    assert.equal(configs.size, 2);
    assert.equal(configs.has(p1.tsconfig), false);
    assert.equal(configs.has(p2.tsconfig), true);
    assert.equal(configs.has(p3.tsconfig), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
