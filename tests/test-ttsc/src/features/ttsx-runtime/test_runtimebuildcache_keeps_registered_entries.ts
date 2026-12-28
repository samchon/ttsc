import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { claimRuntimeProjectDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/claimRuntimeProjectDirectory";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a registered host can return both of its managed entry builds.
 *
 * Registration hands the run owner a saved request for each output. Losing
 * either request compiles the same sources again on the next registration.
 *
 * 1. Produce a project and return its unused output before serving a script. Return
 *    the script at the end.
 * 2. Adopt the build and abandon the preparation.
 * 3. Adopt it in a registration that stops, and claim the next one.
 * 4. After each, require the original bytes on the next run with no further
 *    compilation.
 *
 * @evidence contracts/testing.md#behavioral-verification Real cache requests, registration cleanup, preparation rollback and abandoned run collection move temporary outputs.
 * @evidence contracts/testing.md#independent-expectations Each producer writes a distinct string. The expected producer calls come from the requested projects.
 * @evidence contracts/testing.md#distinguishing-cases The test separates fresh and adopted entry receipts, early return, exit, rollback and a stopped owner. The registered roots unit covers the workspace store.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this export. Each row uses a private tree and a recorded absent owner without starting a process.
 */
export function test_runtimebuildcache_keeps_registered_entries(): void {
  const project = path.join("posix", "project");
  const script = "entry-project";
  const register = () => {
    const root = path.join(
      TestProject.physicalPath(TestProject.tmpdir("ttsx-register-")),
      "runtime",
    );
    const store = path.join(root, "runtime-builds");
    fs.mkdirSync(store, { recursive: true });
    const canChange = (directory: string) =>
      systemRuntimeRunCanChange(directory, root, []);
    const builds: string[] = [];
    const build = (name: string, entry: string) => {
      const run = path.join(root, "project", name);
      const emitDir = path.join(run, "fs", entry);
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      RuntimeBuildCache.run({
        directory: store,
        runDir: run,
        parkIn: run,
        canChange,
        emitDir,
        identity: () => entry,
        admit: () => true,
        replay: () => undefined,
        recordParked: (result) => result,
        build: () => {
          builds.push(entry);
          fs.writeFileSync(output, entry);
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
      assert.equal(fs.readFileSync(output, "utf8"), entry);
      for (const lock of fs.readdirSync(store))
        if (lock.endsWith(".lock"))
          assert.equal(fs.existsSync(path.join(store, lock, "current")), false);
      return { run, emitDir };
    };
    const park = (run: string, discarded?: string): void =>
      RuntimeBuildCache.parkRequested(run, store, canChange, discarded);
    return { root, canChange, builds, build, park };
  };

  const ledger = new TestFailureLedger();
  ledger.row("an early return and an exit", () => {
    const { builds, build, park } = register();
    const first = build("first", project);
    park(first.run, first.emitDir);
    assert.ok(
      !fs.existsSync(first.emitDir),
      "registered project was not parked",
    );
    const { run, emitDir } = build("first", script);
    park(run);
    assert.ok(!fs.existsSync(emitDir), "registered script was not parked");
    build("next", project);
    build("next", script);
    assert.deepEqual(builds, [project, script], "registration recompiled");
  });
  ledger.row("an abandoned preparation", () => {
    const { root, canChange, builds, build, park } = register();
    park(build("first", project).run);
    const failed = build("failed", project);
    ProcessOwnedDirectory.claim(failed.run);
    prepareExecution.abandon({
      cleanupDir: failed.run,
      emitDir: failed.emitDir,
      runtimeCacheDir: root,
      canChangeRuntimeRun: canChange,
      systemProjectRoots: [],
      publications: [],
    });
    assert.equal(fs.existsSync(failed.run), false);
    build("next", project);
    assert.deepEqual(builds, [project], "registration recompiled");
  });
  ledger.row("a stopped registration", () => {
    const { root, canChange, builds, build, park } = register();
    park(build("first", script).run);
    const stopped = build("stopped", script);
    ProcessOwnedDirectory.admit(stopped.run, 2_147_483_646);
    const next = claimRuntimeProjectDirectory(
      root,
      "next",
      undefined,
      canChange,
    );
    assert.equal(fs.existsSync(stopped.run), false);
    build("next", script);
    assert.deepEqual(builds, [script], "registration recompiled");
    park(next);
    ProcessOwnedDirectory.relinquish(next);
  });
  ledger.throwIfFailed("registered entry builds");
}
