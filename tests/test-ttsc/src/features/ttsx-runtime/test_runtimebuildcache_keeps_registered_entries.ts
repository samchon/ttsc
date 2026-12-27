import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { claimRuntimeProjectDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/claimRuntimeProjectDirectory";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a registered host can return both of its managed entry builds.
 *
 * Registration hands the run owner a saved request for each output. Losing
 * either request compiles the same sources again on the next registration.
 *
 * 1. Produce a project and return its unused output before serving a script.
 * 2. Reject changed requests and a replaced output before returning the script.
 * 3. Adopt both, abandon a preparation and reclaim a stopped registration.
 * 4. Require the original bytes on the next run with no further compilation.
 *
 * @evidence contracts/testing.md#behavioral-verification Real cache requests, registration cleanup, preparation rollback and abandoned run collection move temporary outputs.
 * @evidence contracts/testing.md#independent-expectations Each producer writes a distinct string. The expected two producer calls come from the two requested projects.
 * @evidence contracts/testing.md#distinguishing-cases The test separates fresh and adopted entry receipts, early return, exit, rollback, a stopped owner and invalid ownership evidence. The registered roots unit covers the workspace store.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this export. It uses a private tree and a recorded absent owner without starting a process.
 */
export function test_runtimebuildcache_keeps_registered_entries(): void {
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsx-register-"));
  const root = path.join(parent, "runtime");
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
  const project = path.join("posix", "project");
  const script = "entry-project";
  const first = build("first", project);
  RuntimeBuildCache.parkRequested(first.run, store, canChange, first.emitDir);
  assert.ok(!fs.existsSync(first.emitDir), "registered project was not parked");

  const { run, emitDir } = build("first", script);
  const parks = path.join(run, "parks");
  const [name] = fs.readdirSync(parks);
  assert.ok(name);
  const file = path.join(parks, name);
  const original = fs.readFileSync(file, "utf8");
  const plan: RuntimeBuildCache.ParkRequest = JSON.parse(original);
  assert.ok(plan.replacement);
  const foreign = path.join(root, "project", "foreign");
  fs.mkdirSync(path.join(foreign, "parks"), { recursive: true });
  fs.copyFileSync(file, path.join(foreign, "parks", name));
  RuntimeBuildCache.parkRequested(foreign, store, canChange);
  assert.ok(fs.existsSync(emitDir));
  for (const change of [
    { replacement: undefined },
    { job: { ...(plan.job as object), emitDir: run } },
    {
      parked: path.join(
        store,
        "a".repeat(64) + ".pending",
        path.basename(plan.parked),
      ),
    },
  ]) {
    fs.writeFileSync(file, JSON.stringify({ ...plan, ...change }));
    RuntimeBuildCache.parkRequested(run, store, canChange);
    assert.ok(fs.existsSync(emitDir));
  }
  fs.writeFileSync(file, original);
  const held = emitDir + ".saved";
  fs.renameSync(emitDir, held);
  fs.mkdirSync(emitDir);
  RuntimeBuildCache.parkRequested(run, store, canChange);
  assert.ok(fs.existsSync(emitDir));
  fs.rmdirSync(emitDir);
  fs.symlinkSync(held, emitDir, "junction");
  try {
    RuntimeBuildCache.parkRequested(run, store, canChange);
    assert.ok(fs.lstatSync(emitDir).isSymbolicLink());
  } finally {
    if (process.platform === "win32") fs.rmdirSync(emitDir);
    else fs.unlinkSync(emitDir);
  }
  fs.renameSync(held, emitDir);
  RuntimeBuildCache.parkRequested(run, store, canChange);
  assert.ok(!fs.existsSync(emitDir), "registered script was not parked");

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
  const stopped = build("stopped", script);
  ProcessOwnedDirectory.admit(stopped.run, 2_147_483_646);
  const next = claimRuntimeProjectDirectory(root, "next", undefined, canChange);
  assert.equal(fs.existsSync(stopped.run), false);
  build("next", project);
  build("next", script);
  assert.deepEqual(builds, [project, script], "registration recompiled");
  RuntimeBuildCache.parkRequested(next, store, canChange);
  ProcessOwnedDirectory.relinquish(next);
}
