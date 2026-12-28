import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { mapDrive } from "../internal/mapDrive";
import { TestUtilityPlugins } from "../internal/ttsc/internal/TestUtilityPlugins";

/**
 * Verifies a plugin evaluates its TypeScript config for a project on a mapped
 * network drive.
 *
 * The loader of such a config needs a folder on the drive of the config.
 * Windows names every folder there by its share, and that name never matched
 * the drive, so the plugin refused each folder and the build ended (#3717).
 *
 * 1. Create a project with `@ttsc/banner` and a `banner.config.ts`, and map a
 *    drive to it.
 * 2. Build it under the name on that drive.
 * 3. Require success and the text of the config in the output. Remove the drive,
 *    also after a failure.
 *
 * @evidence contracts/testing.md#behavioral-verification The public command builds a project on a real mapped drive. A plugin that finds no folder for its loader ends the build, so the status and the missing output both fail an assertion.
 * @evidence contracts/testing.md#independent-expectations The expected line is the text that the fixture's config exports. Nothing of the loader or its folder enters the expectation.
 * @evidence contracts/testing.md#distinguishing-cases The type annotation in the config needs the TypeScript loader, and the drive differs from that of every temporary folder, so only the folder below node_modules is left. The strip and lint configs share that choice of a folder, whose order the units of configloaderscratch own. test_ttsc_watch_plugin_free_check_keeps_private_incremental_state owns the watch, the check and the run without a plugin.
 * @evidence contracts/testing.md#execution-ownership runCandidateBoundaries runs this export as compiler.mapped-drive-config in the companion of the Windows cell. It needs the built launcher and a Go toolchain.
 * @evidence contracts/e2e.md#necessary-boundary No unit may cross the network, and the units supply the answer of Windows as a value. Only a mapped drive shows which name Windows gives a folder there, and that launcher, plugin and loader agree on it.
 * @evidence contracts/e2e.md#shared-execution One build serves the case. It uses the plugin cache and the Go objects of the companion, whose Metro case compiles the same packages.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The project and the drive belong to this case. The plugin cache is keyed by the content of its sources. The command has ended before the drive is removed, which happens after a failure too.
 * @evidence contracts/e2e.md#preserved-coverage The case is new and replaces none.
 */
export async function case_compiler_mapped_drive_config(): Promise<void | {
  skip: string;
}> {
  const text = "Text of a config on a mapped drive";
  const root = TestProject.physicalPath(
    TestProject.commonJsProject(
      {
        "package.json": '{ "private": true, "type": "commonjs" }\n',
        "banner.config.ts": `const text: string = ${JSON.stringify(text)};\nexport default { text };\n`,
        "src/main.ts": "export const value: number = 1;\n",
      },
      { compilerOptions: { plugins: [{ transform: "@ttsc/banner" }] } },
    ),
  );
  TestUtilityPlugins.seedPackages(root, ["banner"]);
  const drive = mapDrive(root);
  if (drive === undefined) return { skip: "This host maps no network drive" };
  await new TestFailureLedger().run(
    () => {
      const built = TestProject.spawn(TestProject.TTSC_BIN, [], {
        cwd: drive.path,
        env: {
          PATH: TestUtilityPlugins.goPath(),
          TTSC_CACHE_DIR: TestProject.sharedPluginCache(),
          TTSC_GO_CACHE_DIR: TestProject.sharedGoBuildCache(),
        },
      });
      const printed = `${built.stdout}\n${built.stderr}`;
      assert.ifError(built.error);
      assert.equal(built.status, 0, printed);
      const output = path.join(root, "dist", "main.js");
      assert.ok(fs.existsSync(output), printed);
      TestUtilityPlugins.assertSingleBanner(
        fs.readFileSync(output, "utf8"),
        text,
      );
    },
    [drive.release],
    "The build on a mapped drive and the removal of the drive failed",
  );
}
