import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that managed backups serve only after archive failure (#3538).
 *
 * Repacking a completed build reads its outputs again on every run.
 *
 * 1. Finish a prebuild or stop it and publish its parked output inline.
 * 2. Replay cleanup and require one archive read on the next request.
 * 3. Tear one half of the archive and recover without a second build.
 * 4. Require interrupted and oversized work to precede the older archive.
 *
 * @evidence contracts/testing.md#behavioral-verification RuntimeBuildCache runs a guarded dependency generation, consumes its receipt twice and reports each publication and restore.
 * @evidence contracts/testing.md#independent-expectations A warm restore needs one record and no publication reads. Producer labels in the script distinguish recovery and replacement.
 * @evidence contracts/testing.md#distinguishing-cases Each publication mode faces an intact pair and a torn half. An unfinished replacement competes with an intact archive. The launcher adoption unit covers entry receipts.
 * @evidence contracts/testing.md#execution-ownership The runner discovers this unit. It steps publications in process over private temporary trees without a compiler or a launcher.
 */
export async function test_runtimebuildcache_prefers_completed_managed_publications(): Promise<void> {
  const warm = [];
  for (const mode of ["prebuild", "inline"] as const) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-backup-"));
    const directory = path.join(root, "runtime-builds");
    const canChange = (folder: string) =>
      systemRuntimeRunCanChange(folder, root, []);
    let builds = 0;
    let sequence = 0;
    const request = async (
      action: "prebuild" | "inline" | "stop" | "oversized",
      replace = false,
    ) => {
      // A worker can leave both completed and unfinished requests in one run.
      const generation = ++sequence;
      const owner = replace ? 1 : generation;
      const runDir = path.join(root, "project", `run-${owner}`);
      const emitDir = path.join(
        runDir,
        "deps",
        "a".repeat(16),
        "gen-" + generation.toString(16).padStart(32, "0"),
      );
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      const decisions: {
        outcome: string;
        reason?: string;
        documentReads: number;
        outputReads: number;
      }[] = [];
      let publication: RuntimeBuildCache.Publication | undefined;
      RuntimeBuildCache.run({
        directory,
        canChange,
        runDir,
        emitDir,
        parkIn: action === "inline" ? undefined : runDir,
        defer:
          action === "inline"
            ? undefined
            : (pending) => (publication = pending),
        identity: () => "dependency",
        admit: () => true,
        replay: (_result, original) =>
          replace && original !== emitDir ? "changed.ts" : undefined,
        recordParked: (result) => result,
        maxBytes: action === "oversized" ? 1 : undefined,
        onDecision: (decision) => decisions.push(decision),
        build: () => {
          fs.writeFileSync(output, `build ${++builds}`);
          return {
            status: 0,
            stdout: "",
            stderr: "",
            diagnostics: [],
            compilerObservations: {},
            emittedSources: { [output]: [path.join(root, "main.ts")] },
          };
        },
      });
      const text = fs.readFileSync(output, "utf8");
      if (action === "stop") publication?.abandon();
      else if (publication !== undefined)
        for (;;) {
          const progress = publication.step();
          if (progress === true) break;
          if (progress !== false) await progress;
        }
      RuntimeBuildCache.parkRequested(runDir, directory, canChange);
      RuntimeBuildCache.parkRequested(runDir, directory, canChange);
      return { text, decisions };
    };

    if (mode === "inline") await request("stop");
    const published = await request(mode);
    assert.ok(published.decisions.some((row) => row.outcome === "recorded"));
    warm.push(await request(mode));

    const half = mode === "prebuild" ? ".bundle" : ".json";
    const target = fs
      .readdirSync(directory)
      .find((name) => name.endsWith(half));
    assert.ok(target);
    fs.writeFileSync(path.join(directory, target), "torn");
    const recovered = await request(mode);
    assert.equal(recovered.text, "build 1");
    assert.ok(recovered.decisions.some((row) => row.outcome === "recorded"));
    assert.equal(builds, 1);

    const replacement = mode === "prebuild" ? "oversized" : "stop";
    const fresh = await request(replacement, true);
    assert.equal(fresh.text, "build 2");
    if (replacement === "oversized")
      assert.ok(
        fresh.decisions.some((row) => row.reason === "output-byte-limit"),
      );
    assert.equal((await request(mode)).text, "build 2");
    assert.equal(builds, 2);
  }
  const hit = {
    text: "build 1",
    decisions: [
      {
        outcome: "reused",
        reason: undefined,
        documentReads: 1,
        outputReads: 0,
      },
    ],
  };
  assert.deepEqual(
    warm,
    [hit, hit],
    "managed recovery copies took priority over completed archives",
  );
}
