import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a skipped sibling can become a new compiler root (#3551).
 *
 * 1. Point two directories at one tree and report only its first source.
 * 2. Retarget the skipped sibling to another tree with identical names.
 * 3. Require both settlement and persisted replay to refuse the old proof.
 * 4. Replace a regular directory with a link without changing any names.
 *
 * @evidence contracts/testing.md#behavioral-verification Trace recording supplies the actual settlement callback and runtime replay checks the recorded predicates.
 * @evidence contracts/testing.md#independent-expectations The two targets contain the same name. The authored report lists only the first sibling. Its text and identity never change.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged aliases permit reuse. A new physical directory and a change in link membership both invalidate the same names.
 * @evidence contracts/testing.md#execution-ownership The unit owns a temporary project, junctions and content session. No compiler process runs.
 */
export function test_compilertraceobservations_follow_sibling_targets(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({ include: ["src/**/*.ts"] }),
      "one/x.ts": "export {};",
      "two/x.ts": "export {};",
      "src/c/x.ts": "export {};",
    }),
  );
  const at = (name: string) => path.join(root, name);
  const config = at("tsconfig.json");
  const sibling = at("src/b");
  fs.symlinkSync(at("one"), at("src/a"), "junction");
  fs.symlinkSync(at("one"), sibling, "junction");
  const contents = RuntimeInputContents.open(
    config,
    undefined,
    RuntimeInputProof.textCodec,
  );
  try {
    const callbacks: (() => boolean)[] = [];
    const proof = CompilerTraceObservations.observe({
      output: [at("src/a/x.ts"), at("src/c/x.ts")].join("\n"),
      configPaths: [config],
      configInputs: [],
      compilerArgs: [],
      contents: {
        ...contents,
        settlePaths: (relist) => {
          if (relist !== undefined) callbacks.push(relist);
        },
      },
    });
    const settle = callbacks[0];
    assert.ok(proof && settle);
    const replay = () => RuntimeInputProof.replay(proof, at("out"), contents);
    assert.equal(replay(), undefined);
    assert.equal(settle(), true);
    const retarget = (target: string) => {
      if (process.platform === "win32") fs.rmdirSync(sibling);
      else fs.unlinkSync(sibling);
      fs.symlinkSync(at(target), sibling, "junction");
    };
    retarget("two");
    assert.equal(
      replay(),
      sibling,
      "directory replay missed a retargeted sibling",
    );
    assert.equal(settle(), false);
    retarget("one");
    assert.equal(replay(), undefined);
    fs.renameSync(at("src/c"), at("third"));
    fs.symlinkSync(at("third"), at("src/c"), "junction");
    assert.equal(settle(), false, "directory link membership changed");
  } finally {
    contents.close();
  }
}
