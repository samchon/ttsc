import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { claimRuntimeProjectDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/claimRuntimeProjectDirectory";
import { pinSystemRuntimeCachePath } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeCachePath";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a system run retires dead output, and nothing that a project marks.
 *
 * Each run sweeps the runs whose processes are gone and deletes the trash of
 * its cache. Below the system temporary directory a user may have put a project
 * into such a run or into the trash, and its files are no output of the
 * runtime. A marker that the compiler itself copied there, such as an imported
 * `package.json`, makes no project.
 *
 * 1. Leave four runs of an ended process: one with output, one that is a project,
 *    one that holds a project, and one with a proven emitted JSON. Claim a new
 *    run. Only the first and the last leave the run index.
 * 2. Mark the trash itself as a project. The cache is refused, and neither a
 *    retirement nor a drain changes it.
 * 3. Put a project below the unmarked trash. A drain deletes the retired output
 *    beside it and keeps the project.
 *
 * @evidence contracts/testing.md#behavioral-verification The system run claim retires ordinary abandoned output, preserves a nested project in an abandoned run and reclaims a run whose copied JSON has compiler output evidence. Native retirement and drain exercise project markers and payloads in trash at both the root and child level.
 * @evidence contracts/testing.md#independent-expectations Literal sentinel bytes establish preservation and retirement. A native ESRCH query independently establishes the authored owner is dead before product classification.
 * @evidence contracts/testing.md#distinguishing-cases The four runs have the same dead owner and differ in their markers alone. The marked trash is refused as a whole, and the unmarked one loses only what no project owns.
 * @evidence contracts/testing.md#execution-ownership The unit uses an owned temp root, awaits the end of each drain before it looks and starts no installed product.
 */
export async function test_a_system_run_retires_dead_output_and_nothing_a_project_marks(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-system-runs-")),
  );
  const source = path.join(root, "src");
  const temporary = path.join(root, "system-temp");
  const ledger = new TestFailureLedger();
  try {
    fs.mkdirSync(source);
    fs.mkdirSync(temporary);
    const pin = (): string | undefined =>
      pinSystemRuntimeCachePath(source, temporary, [source]);
    const cache = pin();
    assert.ok(cache);
    const canChange = (directory: string): boolean =>
      systemRuntimeRunCanChange(directory, cache, [source]);

    const runs = path.join(cache, "project");
    const abandoned = path.join(runs, "abandoned");
    const foreign = path.join(runs, "foreign");
    const nested = path.join(runs, "nested");
    const generated = path.join(runs, "generated");
    const absentPid = 0x7fffffff;
    assert.throws(() => process.kill(absentPid, 0), { code: "ESRCH" });
    for (const directory of [abandoned, foreign, nested, generated]) {
      fs.mkdirSync(directory, { recursive: true });
      ProcessOwnedDirectory.admit(directory, absentPid);
      assert.equal(ProcessOwnedDirectory.ownership(directory), "abandoned");
    }
    fs.writeFileSync(path.join(abandoned, "output.js"), "abandoned output");
    fs.writeFileSync(path.join(foreign, "go.work"), "go 1.24.0\n");
    const nestedProject = path.join(nested, "fs", "user-project");
    fs.mkdirSync(nestedProject, { recursive: true });
    fs.writeFileSync(path.join(nestedProject, "go.work"), "go 1.24.0\n");
    const emitted = path.join(generated, "fs", "entry", "package.json");
    const original = path.join(source, "package.json");
    fs.mkdirSync(path.dirname(emitted), { recursive: true });
    fs.writeFileSync(original, '{"name":"fixture"}\n');
    fs.copyFileSync(original, emitted);
    fs.writeFileSync(
      path.join(generated, "runtime-manifest.json"),
      JSON.stringify({
        depCacheDir: path.join(generated, "deps"),
        emitDir: path.dirname(emitted),
        emittedSources: { [emitted]: [original] },
      }),
    );

    ledger.row("a project is no run to claim", () =>
      assert.throws(
        () =>
          claimRuntimeProjectDirectory(cache, "foreign", undefined, canChange),
        /system runtime run is not available/,
      ),
    );
    const fresh = claimRuntimeProjectDirectory(
      cache,
      "fresh",
      undefined,
      canChange,
    );
    const trash = path.join(cache, ".trash");
    const [retired, ...extra] = fs.readdirSync(trash);
    assert.ok(retired);
    ledger.row("the claimed run", () =>
      assert.equal(ProcessOwnedDirectory.ownership(fresh), "live"),
    );
    ledger.row("dead output goes to the trash", () => {
      assert.equal(fs.existsSync(abandoned), false);
      assert.deepEqual(extra, []);
      assert.equal(
        fs.readFileSync(path.join(trash, retired, "output.js"), "utf8"),
        "abandoned output",
      );
    });
    ledger.row("an emitted JSON makes no project", () =>
      assert.equal(fs.existsSync(generated), false),
    );
    for (const [name, run, marker] of [
      ["a run that is a project", foreign, path.join(foreign, "go.work")],
      ["a run with a project", nested, path.join(nestedProject, "go.work")],
    ] as const)
      ledger.row(name, () => {
        assert.equal(fs.readFileSync(marker, "utf8"), "go 1.24.0\n");
        assert.equal(ProcessOwnedDirectory.ownership(run), "abandoned");
      });

    // 2. A drain that is asked to end still visits these few trees.
    const trashProject = path.join(trash, "package.json");
    fs.writeFileSync(trashProject, "{}\n");
    ledger.row("a marked trash refuses the cache", () =>
      assert.equal(pin(), undefined),
    );
    ledger.row("a marked trash takes no run", () => {
      assert.equal(RuntimeTrash.retire(fresh, cache, canChange), false);
      assert.equal(ProcessOwnedDirectory.ownership(fresh), "live");
    });
    await ledger.rowAsync("a marked trash is not drained", async () => {
      const asked: string[] = [];
      await RuntimeTrash.drain(cache, (directory) => {
        asked.push(directory);
        return canChange(directory);
      })(0);
      assert.deepEqual(asked, [trash]);
      assert.equal(fs.readFileSync(trashProject, "utf8"), "{}\n");
    });
    fs.unlinkSync(trashProject);

    const project = path.join(trash, "foreign", "nested-project");
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, "go.work"), "go 1.24.0\n");
    fs.writeFileSync(path.join(project, "keep.ts"), "keep project source");
    await ledger.rowAsync("a project below the trash", async () => {
      const asked = new Set<string>();
      await RuntimeTrash.drain(cache, (directory) => {
        asked.add(directory);
        return canChange(directory);
      })(0);
      assert.ok(asked.has(project), "the drain asks for the child");
      assert.equal(fs.existsSync(path.join(trash, retired)), false);
      assert.equal(
        fs.readFileSync(path.join(project, "go.work"), "utf8"),
        "go 1.24.0\n",
      );
      assert.equal(
        fs.readFileSync(path.join(project, "keep.ts"), "utf8"),
        "keep project source",
      );
    });
  } catch (error) {
    ledger.add(error);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
  ledger.throwIfFailed("a system run mistook a project for dead output");
}
