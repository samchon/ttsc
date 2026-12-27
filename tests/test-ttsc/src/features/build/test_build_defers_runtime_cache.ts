import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction } from "node:vm";
import ts from "ts-legacy";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies ordinary builds start without loading runtime cache modules (#3286).
 *
 * 1. Load a fresh build entry and record the modules it requests.
 * 2. Check and emit without requesting a runtime cache or a bundle.
 * 3. Request each separately and check that runtime eligibility runs.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored CommonJS entry calls its real dependencies through a local require that records every request. Each build reaches a supplied compiler.
 * @evidence contracts/testing.md#independent-expectations An ordinary build needs no persistent runtime proof. A cache directory or a bundle alone asks for eligibility, even when the request is ineligible.
 * @evidence contracts/testing.md#distinguishing-cases Initial load, analysis and emit need neither module. Each runtime option reaches the proof owner. The native observation unit covers eligible reuse.
 * @evidence contracts/testing.md#execution-ownership The unit owns its entry and project. The compiler answers in process and the shared module cache stays intact.
 */
export function test_build_defers_runtime_cache(): void {
  const file = path.join(
    TestProject.WORKSPACE_ROOT,
    "packages/ttsc/src/compiler/internal/build/runBuild.ts",
  );
  const require = createRequire(file);
  const javascript = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const start = compileFunction(javascript, ["exports", "require"]);
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-lazy-"));
  TestProject.writeFiles(root, {
    "tsconfig.json": '{"files":["main.ts"]}',
    "main.ts": "export {};\n",
    compiler: "",
  });
  const cache = path.join(root, "cache");
  const requests: RunBuildOptions[] = [
    { emit: false },
    { emit: true },
    { emit: true, bundleRuntimeOutputs: true },
    { emit: true, runtimeCacheDir: cache },
  ];
  for (const request of requests) {
    const loaded = new Set<string>();
    const entry = {} as { runBuild: typeof runBuild };
    start(entry, (name: string) => {
      loaded.add(name);
      return require(name);
    });
    const plain = () =>
      assert.ok(
        !loaded.has("./RuntimeBuildInputs") &&
          !loaded.has("./RuntimeBuildCache"),
        "plain build loaded runtime cache modules",
      );
    plain();
    let calls = 0;
    const result = entry.runBuild({
      ...request,
      cwd: root,
      binary: path.join(root, "compiler"),
      tsconfig: "tsconfig.json",
      edges: {
        spawn: () => {
          ++calls;
          return {
            pid: 1,
            status: 0,
            signal: null,
            output: [],
            stdout: "",
            stderr: "",
          };
        },
      },
    });
    assert.equal(result.status, 0);
    assert.equal(calls, 1);
    if (request.bundleRuntimeOutputs || request.runtimeCacheDir)
      assert.ok(loaded.has("./RuntimeBuildInputs"));
    else plain();
  }
}
