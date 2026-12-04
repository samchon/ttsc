import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { isOrdinarilyClosedReadonlyLauncher } from "../../../utils/src/isOrdinarilyClosedReadonlyLauncher";
import { runtimeTraceDirectory } from "../batch/runtimeTraceDirectory";
import { FixtureFiles } from "../internal/FixtureFiles";

/**
 * Verifies ttsx preserves compiler project ownership through a linked root and
 * when emitting an installed package entry excluded by its config.
 *
 * 1. Create a consumer whose `rootDir` links to sources with an ambient type.
 * 2. Add the real excluded package entry, which has a type error and uses a legacy
 *    decorator under `noEmitOnError`.
 * 3. Run the packed launcher and verify the ambient and decorator witnesses.
 *
 * @evidence contracts/testing.md#behavioral-verification The packaged ttsx launch compiles the linked consumer and loads the excluded TypeScript package root through actual Node resolution. The printed tag and decorator callback arity come from emitted code.
 * @evidence contracts/testing.md#independent-expectations The ambient file authorizes the literal tag. The legacy method decorator receives three arguments under the package's own options. A projectless emit would supply the standard two-argument shape.
 * @evidence contracts/testing.md#distinguishing-cases The consumer must include its ambient declaration through the linked root. The erroneous dependency still produces JS while retaining its own decorator mode despite noEmitOnError.
 * @evidence contracts/testing.md#execution-ownership The boundary runner supplies the installed launcher and selected compiler project to this callback on each required runtime cell.
 * @evidence contracts/e2e.md#necessary-boundary Native project selection through a directory alias, actual emitted legacy decorator code and Node package execution require the installed runtime.
 * @evidence contracts/e2e.md#shared-execution One launch shares the prepared SDK and selected TypeScript installation for both authored project witnesses.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The probe owns a fresh subproject, target directory and cache. It unlinks the directory alias before removing the subproject. The installation owner retains the subproject when launcher closure is unresolved.
 * @evidence contracts/e2e.md#preserved-coverage Combines the ambient declaration and successful runtime tag of the legacy linked root with the excluded package's original erroneous entry and exact decorator arity.
 */
export async function case_installed_runtime_project_ownership(input: {
  project: string;
  launcher: string;
  retain: (reason: string) => void;
}): Promise<void> {
  const root = fs.mkdtempSync(path.join(input.project, "runtime-project-"));
  const alias = path.join(root, "src");
  let linked = false;
  let joined = true;
  await new TestFailureLedger().run(
    () => {
      const source = FixtureFiles.read(
        "ttsc/ttsx_compiles_the_whole_project_when_rootdir_is_a_symlink/inputs-1",
      );
      const consumer = FixtureFiles.read(
        "ttsc/ttsx_emits_an_installed_package_root_whose_config_sets_no_emit_on_error/inputs-1",
      );
      TestProject.writeFiles(root, {
        ...source,
        ...Object.fromEntries(
          Object.entries(consumer).filter(([file]) =>
            file.startsWith("node_modules/"),
          ),
        ),
        "sources/main.ts":
          source["sources/main.ts"] + "\n" + consumer["src/main.ts"],
      });
      fs.symlinkSync(path.join(root, "sources"), alias, "junction");
      linked = true;
      const env = { ...process.env };
      for (const name of Object.keys(env))
        if (
          /^(?:NODE_OPTIONS$|NODE_PATH$|TTSC_(?:BINARY|TSGO_BINARY|CACHE_DIR)$|TTSX_(?:RUNTIME_|DISABLE_CACHE$))/i.test(
            name,
          )
        )
          delete env[name];
      const result = E2eProcessTrace.spawnSync(
        process.execPath,
        [input.launcher, "--no-plugins", "--cwd", root, "src/main.ts"],
        {
          cwd: root,
          env: {
            ...env,
            TTSC_CACHE_DIR: path.join(root, "cache"),
            TTSC_E2E_TRACE: runtimeTraceDirectory(
              root,
              "runtime-project-ownership",
            ),
          },
          encoding: "utf8",
          windowsHide: true,
        },
      );
      joined = isOrdinarilyClosedReadonlyLauncher(result);
      if (!joined) {
        input.retain(
          `Installed runtime project ownership launcher did not join in ${root}`,
        );
        throw new Error(
          "Installed runtime project ownership launcher did not settle",
          { cause: result.error ?? result.signal },
        );
      }
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
        "ran-under-the-project",
        "arguments=3",
      ]);
      assert.doesNotMatch(result.stderr, /Cannot find name 'BUILD_TAG'/);
    },
    [
      () => {
        if (!joined) return;
        if (linked) fs.unlinkSync(alias);
        fs.rmSync(root, { recursive: true });
      },
    ],
    "Installed runtime project ownership and fixture cleanup failed",
  );
}
