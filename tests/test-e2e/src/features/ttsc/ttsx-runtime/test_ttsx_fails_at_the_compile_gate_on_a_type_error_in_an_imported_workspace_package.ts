import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { isOrdinarilyClosedReadonlyLauncher } from "../../../../../utils/src/isOrdinarilyClosedReadonlyLauncher";
import { FixtureFiles } from "../../../internal/FixtureFiles";

/**
 * Verifies ttsx still fails at the compile gate on a type error inside an
 * imported workspace package.
 *
 * The runtime hooks are deliberately runtime-only: they must not weaken the
 * up-front type-check. ttsx's tsgo build deep-checks the whole program,
 * including workspace neighbours reached through imports, so a type error in a
 * symlinked workspace dependency must abort before the entry ever runs.
 *
 * 1. Create an ESM project plus a symlinked `ws-dep` whose source contains a type
 *    error, imported by the entry.
 * 2. Run ttsx against the entry.
 * 3. Assert it exits non-zero, names the dependency file, and prints no output.
 *
 * @evidence contracts/testing.md#behavioral-verification One real compiler gate reports both an imported symlinked workspace type error and a consumer number-to-string type error; nonzero status, named dependency, project-check diagnostic, empty stdout, absent side-effect marker and empty runtime project output pin failure before execution.
 * @evidence contracts/testing.md#independent-expectations Literal incompatible string/number assignments violate TypeScript strict typing independently of the compiler's diagnostics; a failing preparation must not execute marker writes or retain its run output.
 * @evidence contracts/testing.md#distinguishing-cases The same program has errors in both the consumer and symlinked workspace, so reporting one cannot hide failure to check the other; malformed config, excluded entry strict checking and successful emit are separate boundaries.
 * @evidence contracts/testing.md#execution-ownership The legacy scenario runner uses the built launcher. The candidate boundary runner uses the packed launcher and its selected TypeScript project with the same authored fixture and assertions.
 * @evidence contracts/e2e.md#necessary-boundary Native compiler traversal across a physical workspace link and launcher diagnostic/cleanup channels must work together; option or project-selection unit results cannot prove that check-before-execution connection.
 * @evidence contracts/e2e.md#shared-execution Former consumer-only failure checks now join the existing workspace failure program, sharing one native compiler preparation and launcher instead of a separate failing project host.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The isolated symlink target and explicit runtime cache contain no prebuilt output. The packed launch supplies no workspace compiler overrides. The linked directory is unlinked before the owned tree is removed. A launcher without ordinary closure retains the fixture.
 * @evidence contracts/e2e.md#preserved-coverage Original workspace nonzero, dependency-file and empty-stdout assertions remain; all former consumer-only nonzero, project-check failed, number-to-string diagnostic, no program output/marker and existing-empty project-cache assertions execute here.
 */
export async function test_ttsx_fails_at_the_compile_gate_on_a_type_error_in_an_imported_workspace_package(installed?: {
  project: string;
  launcher: string;
  retain: (reason: string) => void;
}): Promise<void> {
  const root = TestProject.tmpdir(
    "ttsx-workspace-type-gate-",
    installed?.project,
  );
  const alias = path.join(root, "node_modules", "ws-dep");
  let linked = false;
  let settled = true;
  await new TestFailureLedger().run(
    () => {
      TestProject.writeFiles(
        root,
        FixtureFiles.read(
          "ttsc/ttsx_fails_at_the_compile_gate_on_a_type_error_in_an_imported_workspace_package/inputs-1",
        ),
      );
      fs.mkdirSync(path.dirname(alias));
      fs.symlinkSync(path.join(root, "packages", "ws-dep"), alias, "junction");
      linked = true;

      const marker = path.join(root, "type-error-marker.txt");
      const cacheDir = path.join(root, ".ttsx-cache");
      const args = ["--cwd", root, "--cache-dir", cacheDir, "src/main.ts"];
      const env = { TTSX_MARKER: marker };
      const result = installed
        ? TestProject.spawn(process.execPath, [installed.launcher, ...args], {
            cwd: root,
            env: {
              ...env,
              NODE_OPTIONS: undefined,
              NODE_PATH: undefined,
              TTSC_BINARY: undefined,
              TTSC_TSGO_BINARY: undefined,
            },
          })
        : TestProject.spawn(TestProject.TTSX_BIN, args, { cwd: root, env });
      settled = isOrdinarilyClosedReadonlyLauncher(result);
      if (!settled) {
        const reason = "Workspace type-gate launcher did not settle in " + root;
        TestProject.retainTemporaryDirectory(root, reason);
        installed?.retain(reason);
        throw new Error(reason, { cause: result.error ?? result.signal });
      }

      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /ws-dep[\\/]src[\\/]index\.ts/);
      assert.equal(result.stdout.trim(), "");
      assert.match(result.stderr, /project check failed/);
      assert.match(
        result.stderr,
        /Type 'number' is not assignable to type 'string'/,
      );
      assert.match(
        result.stderr,
        /Type 'string' is not assignable to type 'number'/,
      );
      assert.doesNotMatch(result.stdout, /should-not-run/);
      assert.equal(fs.existsSync(marker), false);
      const projectCache = path.join(cacheDir, "project");
      assert.equal(fs.existsSync(projectCache), true);
      assert.deepEqual(fs.readdirSync(projectCache), []);
    },
    [
      () => {
        if (!settled) return;
        if (linked) fs.unlinkSync(alias);
        fs.rmSync(root, { recursive: true });
      },
    ],
    "Workspace type gate and fixture cleanup failed",
  );
}
