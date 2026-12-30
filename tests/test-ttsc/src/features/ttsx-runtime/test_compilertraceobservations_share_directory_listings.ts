import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies overlapping projects share directory reads within one pass.
 *
 * 1. Include the same tree with different extension and descent rules.
 * 2. Count enumerations in both orders, including a link back to the root.
 * 3. Ask the settlement callback to check a new file in the shared tree.
 *
 * @evidence contracts/testing.md#behavioral-verification V8 counts calls to the compiler entry reader during real trace recording. The settlement callback compares a fresh listing.
 * @evidence contracts/testing.md#independent-expectations The layout has four distinct reached paths. Only the JavaScript project selects scripts. The link ends at its first return.
 * @evidence contracts/testing.md#distinguishing-cases Both visit orders must preserve extension unions and independent exclusions. A later pass must notice the addition.
 * @evidence contracts/testing.md#execution-ownership The unit owns temporary files, a junction, the in-process profiler and an authored settlement request.
 */
export async function test_compilertraceobservations_share_directory_listings(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const project = (allowJs: boolean) =>
    JSON.stringify({
      compilerOptions: { composite: true, allowJs },
      include: ["shared"],
      exclude: allowJs ? [] : ["shared/scripts"],
      references: [{ path: "./leaf.json" }],
    });
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "main.ts": "export {};",
      "ts.json": project(false),
      "js.json": project(true),
      "leaf.json": '{"files":["main.ts"]}',
      "shared/main.ts": "export {};",
      "shared/main.js": "export {};",
      "shared/common/api.ts": "export {};",
      "shared/scripts/one.js": "export {};",
    }),
  );
  const at = (file: string) => path.join(root, file);
  const config = at("tsconfig.json");
  const link = at("shared/common/back");
  fs.symlinkSync(at("shared"), link, "junction");
  const inspector = new Session();
  inspector.connect();
  try {
    await inspector.post("Profiler.enable");
    await inspector.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    for (const reverse of [false, true]) {
      const paths = ["./ts.json", "./js.json"];
      if (reverse) paths.reverse();
      fs.writeFileSync(
        config,
        JSON.stringify({
          files: ["main.ts"],
          references: paths.map((path) => ({ path })),
        }),
      );
      const contents = RuntimeInputContents.open(
        config,
        undefined,
        RuntimeInputProof.textCodec,
      );
      const added = at("shared/common/added.ts");
      try {
        let settled: boolean | undefined;
        await inspector.post("Profiler.takePreciseCoverage");
        const proof = CompilerTraceObservations.observe({
          output: at("main.ts"),
          configPaths: [config],
          configInputs: [],
          compilerArgs: [],
          manifestLine: "7.1",
          contents: {
            ...contents,
            settlePaths: (relist) => {
              fs.writeFileSync(added, "export {};");
              settled = relist!();
            },
          },
        });
        const { result } = await inspector.post("Profiler.takePreciseCoverage");
        const calls = result
          .flatMap(({ functions }) => functions)
          .filter(({ functionName }) => functionName === "listCompilerEntries")
          .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
        assert.equal(calls, 2 * 4, "overlapping projects reread a directory");
        assert.equal(settled, false);
        assert.ok(proof);
        assert.deepEqual(proof[at("shared")]?.accessibleEntries?.files, [
          "main.js",
          "main.ts",
        ]);
        assert.deepEqual(
          proof[at("shared/scripts")]?.accessibleEntries?.files,
          ["one.js"],
        );
        assert.deepEqual(proof[link]?.realpath, {
          ok: true,
          path: fs.realpathSync.native(at("shared")),
        });
      } finally {
        contents.close();
        fs.rmSync(added, { force: true });
      }
    }
  } finally {
    inspector.disconnect();
    if (process.platform === "win32") fs.rmdirSync(link);
    else fs.unlinkSync(link);
  }
}
