import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/** How a run hands its build over. */
type Mode = "inline" | "launcher" | "worker";

/**
 * Verifies a managed store serves its run whichever moment its access ends.
 *
 * The guard is asked again before each step, because a folder of the store can
 * become a link while a build runs. A step that throws on a refusal, or leaves
 * half a delivery, would cost the program its build.
 *
 * 1. Prepare a store with a parked or a stored build.
 * 2. Make one request and refuse every folder from the first, second or any later
 *    question on. Require the whole output each time.
 * 3. Require an untouched store when the first question is refused.
 * 4. Restore the access and require a whole build with no torn document. The
 *    request that was never refused must leave a build to reuse.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache publishes, restores, adopts and parks real folders. Each run reads the script it was given.
 * @evidence contracts/testing.md#independent-expectations The producer writes one known text, and the refused store is compared with its own listing before the request.
 * @evidence contracts/testing.md#distinguishing-cases Every question of a request is once the first refused one. The four requests publish a parked build, restore a stored one, adopt a parked one and replace one from a worker.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process. The locks stay available, since the unit of the build admission owns their refusal.
 */
export async function test_runtimebuildcache_serves_its_run_when_access_is_withdrawn(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-withdrawn-"));
  let sequence = 0;
  const request = async (
    store: string,
    mode: Mode,
    moved: boolean,
    limit: number,
  ): Promise<{ asked: number; built: boolean; reasons: string[] }> => {
    const generation = (++sequence).toString(16).padStart(32, "0");
    const runDir = path.join(path.dirname(store), "project", generation);
    const emitDir =
      mode === "worker"
        ? path.join(runDir, "deps", "a".repeat(16), `gen-${generation}`)
        : path.join(runDir, "fs", "emit");
    const output = path.join(emitDir, "main.js");
    fs.mkdirSync(emitDir, { recursive: true });
    let asked = 0;
    const canChange = (directory: string): boolean =>
      directory.includes(".lock") || ++asked <= limit;
    let built = false;
    let publication: RuntimeBuildCache.Publication | undefined;
    const reasons: string[] = [];
    const result = RuntimeBuildCache.run({
      directory: store,
      canChange,
      runDir,
      emitDir,
      incremental: true,
      parkIn: mode === "worker" ? runDir : undefined,
      defer:
        mode === "inline" ? undefined : (pending) => (publication = pending),
      identity: () => "request",
      environmentValue: () => "on",
      admit: () => true,
      replay: (_result, original) =>
        moved && original !== emitDir ? "changed.ts" : undefined,
      recordParked: (parked) => parked,
      onDecision: ({ reason }) => reasons.push(reason ?? ""),
      build: (incremental) => {
        built = true;
        incremental?.seedEmit?.();
        fs.writeFileSync(output, "built");
        fs.writeFileSync(path.join(emitDir, ".ttsc.tsbuildinfo"), "{}");
        return {
          status: 0,
          stdout: "",
          stderr: "",
          diagnostics: [],
          compilerObservations: {},
          environmentInputs: { MODE: "on" },
          emittedSources: { [output]: [path.join(root, "main.ts")] },
        };
      },
    });
    assert.equal(result.status, 0);
    assert.deepEqual(Object.keys(result.emittedSources ?? {}), [output]);
    assert.equal(fs.readFileSync(output, "utf8"), "built");
    if (mode === "launcher") publication?.park();
    else if (publication !== undefined)
      for (;;) {
        const progress = publication.step();
        if (progress === true) break;
        if (progress !== false) await progress;
      }
    if (mode === "worker")
      RuntimeBuildCache.parkRequested(runDir, store, canChange);
    return { asked, built, reasons };
  };
  const listing = (store: string): string[] =>
    (fs.readdirSync(store, { recursive: true }) as string[]).sort();

  const rows: [
    name: string,
    before: "parked" | "stored",
    mode: Mode,
    moved: boolean,
  ][] = [
    ["publish a parked build", "parked", "inline", false],
    ["restore a stored build", "stored", "inline", false],
    ["adopt a parked build", "parked", "launcher", false],
    ["replace a parked build", "parked", "worker", true],
  ];
  for (const [name, before, mode, moved] of rows)
    for (let limit = 0; ; ++limit) {
      assert.ok(limit < 1_000, `${name} never ran without a refusal`);
      const store = path.join(root, String(++sequence), "runtime-builds");
      const prepare = before === "parked" ? "launcher" : "inline";
      await request(store, prepare, false, Infinity);
      const prepared = listing(store);
      const { asked, built } = await request(store, mode, moved, limit);
      if (limit === 0) {
        assert.equal(built, true, `${name} used a refused store`);
        assert.deepEqual(listing(store), prepared, `${name} changed the store`);
      }
      const next = await request(store, "inline", false, Infinity);
      for (const reason of next.reasons)
        assert.doesNotMatch(
          reason,
          /^(?:document-validation|output-restoration)-failed$/,
          `${name} left a torn build at question ${limit}`,
        );
      if (asked > limit) continue;
      assert.equal(next.built, false, `${name} left no build`);
      break;
    }
}
