import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies a script rewritten with an inline map leaves no external map in the
 * incremental payload. The old bytes count against admission (#3539).
 *
 * 1. Seed two scripts with external maps for a project with one edited source.
 * 2. Require both the newly written map and the unchanged script's map.
 * 3. Fail a checked build and retry from the same seed with inline maps.
 * 4. Check the files and script owners for both compiler reports.
 *
 * @evidence contracts/testing.md#behavioral-verification runBuild consumes TSFILE rows and native output records over private seeded files. The assertions inspect the directory before cache publication.
 * @evidence contracts/testing.md#independent-expectations Each report identifies the exact writes. Only the unchanged script can carry an earlier map. Source ownership names scripts alone.
 * @evidence contracts/testing.md#distinguishing-cases A changed map, a carried map, a rejected emit and inline replacements exercise both paths with the same prior build information. The file versions unit checks pending owners.
 * @evidence contracts/testing.md#execution-ownership This unit supplies both compiler replies in process. TestProject owns the files and no compiler starts.
 */
export function test_runtime_incremental_retires_superseded_maps(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "src/a.ts": "export const a = 2;",
      "src/b.ts": "export const b = 1;",
    }),
  );
  const compiler = new AuthoredCompiler(root);
  const a = path.join(root, "src/a.ts");
  const b = path.join(root, "src/b.ts");
  const state = ".ttsc.tsbuildinfo";
  const info = (version: string): string =>
    JSON.stringify({
      version: AuthoredCompiler.VERSION,
      fileNames: ["../src/a.ts", "../src/b.ts"],
      fileInfos: [version, "b1"],
    });
  const previous = path.join(root, "previous");
  const unchanged = "exports.b = 1;\n//# sourceMappingURL=b.js.map";
  TestProject.writeFiles(previous, {
    [state]: info("a1"),
    "a.js": "exports.a = 1;\n//# sourceMappingURL=a.js.map",
    "a.js.map": "old a map",
    "b.js": unchanged,
    "b.js.map": "old b map",
  });
  const stale: string[] = [];
  for (const lane of ["external", "native"])
    for (const mode of ["separate", "failed", "inline"]) {
      const native = lane === "native";
      const failed = mode === "failed";
      const separate = mode === "separate";
      const directory = `${lane}-${mode}`;
      const emitDir = path.join(root, directory);
      const file = (name: string): string => path.join(emitDir, name);
      fs.mkdirSync(emitDir);
      TestProject.writeFiles(root, {
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            rootDir: "src",
            [separate ? "sourceMap" : "inlineSourceMap"]: true,
          },
          include: ["src"],
        }),
      });
      const owners = { [file("a.js")]: [a], [file("b.js")]: [b] };
      const output: Record<string, string> = { [state]: info("a2") };
      if (separate) {
        output["a.js.map"] = "new a map";
        output["a.js"] = "exports.a = 2;\n//# sourceMappingURL=a.js.map";
      } else if (!failed) {
        const inline =
          "\n//# sourceMappingURL=data:application/json;base64,e30=";
        output["a.js"] = "exports.a = 2;" + inline;
        output["b.js"] = "exports.b = 1;" + inline;
      }
      const rows = Object.keys(output).map((name) => `TSFILE: ${file(name)}`);
      const result = compiler.run(() =>
        runBuild({
          cwd: root,
          binary: compiler.binary,
          tsconfig: path.join(root, "tsconfig.json"),
          emit: true,
          forceEmitProvenance: true,
          isolateOutputsTo: emitDir,
          outDir: emitDir,
          pinInferredRootDir: true,
          privateEmitRootDir: path.join(root, "src"),
          runtimeIncrementalEmit: true,
          runtimeIncrementalSeedEmit: () =>
            RuntimeIncrementalState.seedEmitDir({
              targetEmitDir: emitDir,
              sourceEmitDir: previous,
              fromDirectory: previous,
              relocatedEmittedSources: owners,
            }),
          env: native ? { TTSC_PRIVATE_CONFIG_OVERLAY: "[]" } : {},
          edges: {
            compiler: () => path.join(root, "host"),
            spawn: (_, args) => {
              assert.equal(args[0] === "api-compile", native);
              assert.equal(fs.readFileSync(file(state), "utf8"), info("a1"));
              if (!native) TestProject.writeFiles(emitDir, output);
              return {
                pid: 1,
                signal: null,
                output: [],
                status: failed ? 1 : 0,
                stderr: failed ? "check failed\n" : "",
                stdout: native
                  ? JSON.stringify({
                      diagnostics: [],
                      output: Object.fromEntries(
                        Object.entries(output).map(([name, text]) => [
                          `${directory}/${name}`,
                          text,
                        ]),
                      ),
                      emittedSources: failed
                        ? {}
                        : separate
                          ? { [file("a.js")]: [a] }
                          : owners,
                      programFiles: [a, b],
                    })
                  : [...rows, a, b, ""].join("\n"),
              };
            },
          },
        }),
      );
      assert.equal(result.status, failed ? 1 : 0, result.stderr);
      if (failed) {
        assert.deepEqual(fs.readdirSync(emitDir), [state]);
        continue;
      }
      assert.deepEqual({ ...result.emittedSources }, owners);
      assert.equal(fs.readFileSync(file("a.js"), "utf8"), output["a.js"]);
      assert.equal(
        fs.readFileSync(file("b.js"), "utf8"),
        separate ? unchanged : output["b.js"],
      );
      assert.equal(fs.readFileSync(file(state), "utf8"), info("a2"));
      if (separate) {
        assert.equal(fs.readFileSync(file("a.js.map"), "utf8"), "new a map");
        assert.equal(fs.readFileSync(file("b.js.map"), "utf8"), "old b map");
      } else
        for (const name of ["a.js.map", "b.js.map"])
          if (fs.existsSync(file(name))) stale.push(`${lane}/${name}`);
    }
  assert.deepEqual(
    stale,
    [],
    "A rewritten inline script retained its seeded external map",
  );
}
