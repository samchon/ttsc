import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { runTtsx } from "../../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";

/**
 * Verifies that a launch ending before child close frees its deferred builds
 * for another request in the same process (#3239).
 *
 * 1. Let the project compile and record the admission it holds.
 * 2. Fail the entry build, interrupt preparation, block the manifest or refuse
 *    spawn. Also complete a run normally.
 * 3. Reacquire every observed admission without waiting.
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher owns the real publication and the next request uses the production admission protocol.
 * @evidence contracts/testing.md#independent-expectations Every original lock must be free when the launcher returns. Each interruption has its own status and failure channel.
 * @evidence contracts/testing.md#distinguishing-cases The entry failure precedes transfer. The signal, manifest failure and synchronous spawn failure each bypass child close. A normal child closes.
 * @evidence contracts/testing.md#execution-ownership Authored compiler replies, a signal receiver and a child emitter work in process over private directories.
 */
export async function test_ttsx_releases_admission_when_launch_is_abandoned(): Promise<void> {
  for (const cause of ["entry", "signal", "manifest", "spawn", "normal"]) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-abandon-"));
    const compiler = new AuthoredCompiler(root);
    const system = new AuthoredLauncherSystem();
    const cache = path.join(root, ".cache");
    const store = path.join(cache, "runtime-builds");
    const locks = new Set<string>();
    fs.writeFileSync(path.join(root, "tsconfig.json"), '{"files":["main.ts"]}');
    fs.writeFileSync(path.join(root, "main.ts"), "export const n = 1;\n");
    fs.writeFileSync(path.join(root, "tool.ts"), "export const x = 2;\n");
    const observe = (): void => {
      for (const name of fs.readdirSync(store))
        if (name.endsWith(".lock")) locks.add(path.join(store, name));
    };
    compiler.interfere = (reply) => {
      observe();
      if (cause === "entry")
        compiler.interfere = () => ({ status: 1, stderr: "entry failed\n" });
      if (cause === "signal") system.receive("SIGINT");
      if (cause === "manifest") {
        const runs = path.join(cache, "project");
        const run = fs
          .readdirSync(runs)
          .find((name) => fs.existsSync(path.join(runs, name, "fs")));
        assert.ok(run);
        fs.mkdirSync(path.join(runs, run, "runtime-manifest.json"));
      }
      return reply;
    };
    compiler.settle();
    const status = await compiler.run(() =>
      runTtsx(
        [
          "--cwd",
          root,
          "--binary",
          compiler.binary,
          "--cache-dir",
          cache,
          "tool.ts",
        ],
        cause === "spawn"
          ? {
              ...system,
              spawn: () => {
                observe();
                throw new Error("spawn refused");
              },
            }
          : system,
      ),
    );
    assert.equal(
      status,
      cause === "normal" ? 0 : cause === "signal" ? 1 : 2,
      system.printed.stderr,
    );
    if (cause === "entry") assert.match(system.printed.stderr, /entry failed/);
    if (cause === "signal") assert.ok(system.events.includes("kill SIGINT"));
    if (cause === "manifest")
      assert.match(system.printed.stderr, /runtime-manifest\.json/);
    if (cause === "spawn")
      assert.equal(system.printed.stderr, "spawn refused\n");
    assert.equal(system.programs.length, cause === "normal" ? 1 : 0);
    assert.equal(locks.size, cause === "spawn" ? 2 : 1);
    for (const lock of locks) {
      const acquired = RuntimeBuildAdmission.tryEnter(lock);
      assert.ok(acquired, `abandoned runtime admission on ${cause}`);
      acquired.release();
    }
  }
}
