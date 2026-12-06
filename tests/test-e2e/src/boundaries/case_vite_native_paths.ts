import {
  TestProject,
  TestUnpluginProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

import { BatchWorkspace } from "../batch/BatchWorkspace";
import { OwnedE2eEntry } from "../batch/OwnedE2eEntry";
import { assertViteProgramPaths } from "../internal/unplugin/internal/assertViteProgramPaths";
import { programRuns } from "../internal/unplugin/internal/real-native-envelope/programRuns";

/**
 * Verifies the actual native Program receives Vite's alias settings.
 *
 * @evidence contracts/testing.md#behavioral-verification Vite calls the built adapter and the loaded Program writes its paths. The same Program rewrites an authored marker that must appear in the emitted bundle.
 * @evidence contracts/testing.md#independent-expectations The original Vite alias table supplies the expected keys and target order. Authored Go probe options make the independent fixture marker A:PLUGIN:z.
 * @evidence contracts/testing.md#distinguishing-cases Exact, root-relative and trailing-slash alias targets have distinct receipts. The installed lane requires the unplugin option supported by 7.1.
 * @evidence contracts/testing.md#execution-ownership The compatibility registry awaits one contained child. Portable configuration and path decisions belong to the generated-tsconfig unit.
 * @evidence contracts/e2e.md#necessary-boundary Actual Vite configuration and native option delivery must agree with the installed compiler.
 * @evidence contracts/e2e.md#shared-execution One compact Vite build and one native Program cover the entire alias table.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The child owns every fixture file. Unresolved child retirement retains the allocation, shared cache and installed tools.
 * @evidence contracts/e2e.md#preserved-coverage The native alias order, unsupported trailing-slash aliases and one Program survive from the larger Vite actor.
 */
export async function case_vite_native_paths(installed?: {
  launcher: string;
  binary: string;
  retain(reason: string): void;
}): Promise<void> {
  const allocation = TestProject.tmpdir("ttsc-vite-native-paths-");
  const cwd = TestProject.physicalPath(allocation);
  TestUnpluginProject.ensureSharedCacheDir();
  const result = await OwnedE2eEntry.run({
    cwd: TestProject.WORKSPACE_ROOT,
    entry: path.join(
      import.meta.dirname,
      "../../fixtures/unplugin/vite-native-paths.mts",
    ),
    args: installed ? [cwd, "tsgo-7.1"] : [cwd],
    execArgv: [
      "--import",
      pathToFileURL(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "config/register-typescript-loader.mjs",
        ),
      ).href,
    ],
    env: {
      ...process.env,
      TEMP: cwd,
      TMP: cwd,
      TMPDIR: cwd,
      ...(installed && {
        TTSC_BINARY: installed.launcher,
        TTSC_TSGO_BINARY: installed.binary,
      }),
    },
    signal: AbortSignal.timeout(900_000),
    observeRetirement: (state) => {
      if (state === "unknown") {
        const reason = "Vite native paths worker retirement is unknown";
        TestProject.retainTemporaryDirectory(allocation, reason);
        TestProject.retainSharedPluginCache(reason);
        installed?.retain(reason);
      }
    },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0);
}

export namespace case_vite_native_paths {
  /** Build one owned project with the actual compiler paths probe. */
  export async function run(installed = false): Promise<void> {
    const pathsReceipt = path.join(process.cwd(), "native-program-paths.jsonl");
    const runLog = path.join(process.cwd(), "program-runs");
    const probeName = "vite-native-paths";
    const root = TestProject.physicalPath(
      TestUnpluginProject.createProject({
        source:
          'export const value = "__TTSC_NATIVE_PIPELINE__";\nconsole.log(value);\n',
        plugins: [
          {
            transform: "./compile-probe.cjs",
            name: probeName,
            fixtureSource: path.join(
              TestProject.WORKSPACE_ROOT,
              "packages/unplugin/test/fixtures/compile-probe-module/compile-probe",
            ),
            operation: "source-pipeline",
            prefix: "a:",
            suffix: ":z",
            runLog,
            pathsReceipt,
          },
        ],
      }),
    );
    fs.copyFileSync(
      path.join(import.meta.dirname, "../../fixtures/shared/compile-probe.cjs"),
      path.join(root, "compile-probe.cjs"),
    );
    TestProject.writeFiles(root, {
      "src/data.json": '{"source":"vite"}\n',
      "src/type-population/index.ts": "export type AliasMarker = true;\n",
    });
    const vite = await TestUnpluginRuntime.loadUnpluginAdapter("vite");
    const result = await build({
      root,
      configFile: false,
      logLevel: "silent",
      resolve: {
        alias: {
          "@data": path.join(root, "src/data.json"),
          "@typed": "/src/type-population",
          "@trail/": path.join(root, "src/type-population"),
        },
      },
      build: {
        minify: false,
        rollupOptions: { input: TestUnpluginProject.mainFile(root) },
        write: false,
      },
      plugins: [vite(installed ? { runExternalCode: false } : undefined)],
    });
    assert.ok(!Array.isArray(result) && "output" in result);
    const source = TestUnpluginProject.collectRollupOutputCode(result.output);
    assert.match(source, /A:PLUGIN:z/);
    assert.doesNotMatch(source, /__TTSC_NATIVE_PIPELINE__/);
    assert.equal(programRuns(runLog), 1);
    const receipts = BatchWorkspace.readPathsReceipts({ pathsReceipt });
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]!.name, probeName);
    assertViteProgramPaths(root, receipts[0]!.paths);
  }
}
