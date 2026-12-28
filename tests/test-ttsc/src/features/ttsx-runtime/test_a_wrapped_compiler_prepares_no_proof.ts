import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { RuntimeBuildInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies a run whose compiler is a wrapper reads none of the inputs of a
 * proof.
 *
 * Its build is never stored, so what the proof would need costs time for
 * nothing (samchon/ttsc#3494).
 *
 * 1. Ask for the proof of a run with the compiler of its package, and require its
 *    inputs read.
 * 2. Ask for one with another executable, and require no proof and no read.
 *
 * @evidence contracts/testing.md#behavioral-verification The production factory decides, and getters on the request record what it reads.
 * @evidence contracts/testing.md#independent-expectations The executable of this process is no compiler of any package.
 * @evidence contracts/testing.md#distinguishing-cases The two requests differ in the selected executable alone, and the first one shows that the getters see a read.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over an authored compiler, which is resolved and never started.
 */
export function test_a_wrapped_compiler_prepares_no_proof(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"private":true}',
      "tsconfig.json": '{"compilerOptions":{},"include":["src"]}',
      "src/main.ts": "export const value = 1;\n",
    }),
  );
  const compiler = new AuthoredCompiler(root);
  const selected = compiler.run(() =>
    BuildExecution.resolveExecutionContext({
      cwd: root,
      env: { TTSC_TSGO_BINARY: undefined },
      plugins: false,
    }),
  );
  const isolateOutputsTo = path.join(root, "private-emit");
  const ask = (binary: string): [boolean, boolean] => {
    let read = false;
    const options: RunBuildOptions = {
      emit: true,
      forceEmitProvenance: true,
      isolateOutputsTo,
      runtimeCacheDir: path.join(root, "cache", "runtime-builds"),
      get outDir() {
        read = true;
        return isolateOutputsTo;
      },
      env: {
        get TTSC_TEST_UNRELATED() {
          read = true;
          return "value";
        },
      },
    };
    const proof = compiler.run(() =>
      RuntimeBuildInputs.create(options, {
        ...selected,
        tsgo: resolveTsgo({ binary, cwd: root }),
      }),
    );
    return [proof !== undefined, read];
  };
  assert.deepEqual(ask(compiler.binary), [true, true]);
  assert.deepEqual(ask(process.execPath), [false, false]);
}
