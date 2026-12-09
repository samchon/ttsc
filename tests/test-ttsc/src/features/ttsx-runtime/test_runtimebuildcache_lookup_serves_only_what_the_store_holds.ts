import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies a store lookup serves a stored build and answers a miss without
 * producing or admitting anything.
 *
 * The ttsx launcher asks whether an entry's own build is stored before it
 * decides which build to produce. A lookup that built on a miss would compile
 * the build the caller was deciding against, and one that took the request's
 * admission would make a concurrent producer wait for a build nobody makes.
 *
 * 1. Look up an empty store: undefined, no build, no admission lock.
 * 2. Build and store the request through `run`.
 * 3. Look it up again: the stored output is served without building.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store runs over an owned tree; the producer counts its calls and the store directory shows whether an admission lock was taken.
 * @evidence contracts/testing.md#independent-expectations The scenario decides when the store holds the request, so whether a lookup serves follows from it.
 * @evidence contracts/testing.md#distinguishing-cases A lookup that built, or took admission, on a miss changes the count or leaves a lock directory; one that missed a stored build returns undefined.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls the portable store over an owned temporary tree; no compiler runs and finally removes the tree.
 */
export function test_runtimebuildcache_lookup_serves_only_what_the_store_holds(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-cache-lookup-"));
  try {
    const directory = path.join(root, "store");
    let builds = 0;
    let sequence = 0;
    const request = () => {
      const emitDir = path.join(root, `run-${++sequence}`, "emit");
      fs.mkdirSync(emitDir, { recursive: true });
      const observed = (fresh: TtscBuildResult): TtscBuildResult => ({
        ...fresh,
        compilerObservations: { disk: {} },
      });
      return {
        emitDir,
        props: {
          directory,
          emitDir,
          capture: () => undefined,
          admit: () => true,
          identity: () => "entry",
          replay: (stored: TtscBuildResult) =>
            stored.compilerObservations?.disk === undefined
              ? "disk"
              : undefined,
          record: observed,
        },
      };
    };
    const build = (emitDir: string) => (): TtscBuildResult => {
      builds++;
      const output = path.join(emitDir, "index.js");
      fs.writeFileSync(output, "stored");
      return {
        status: 0,
        diagnostics: [],
        stdout: "",
        stderr: "",
        emittedSources: { [output]: [path.join(root, "index.ts")] },
      };
    };

    const missed = request();
    assert.equal(RuntimeBuildCache.lookup(missed.props), undefined);
    assert.equal(builds, 0, "a lookup builds nothing");
    assert.deepEqual(
      fs.existsSync(directory)
        ? fs.readdirSync(directory).filter((name) => name.endsWith(".lock"))
        : [],
      [],
      "a lookup takes no admission",
    );

    const produced = request();
    RuntimeBuildCache.run({
      ...produced.props,
      build: build(produced.emitDir),
    });
    assert.equal(builds, 1);

    const served = request();
    const result = RuntimeBuildCache.lookup(served.props);
    assert.ok(result, "the stored build is served");
    assert.equal(builds, 1, "served without building");
    const output = Object.keys(result.emittedSources ?? {})[0]!;
    assert.equal(fs.readFileSync(output, "utf8"), "stored");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
