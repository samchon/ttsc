import assert from "node:assert/strict";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the manifests of a compile count whole when nobody knows which
 * members its compiler reads.
 *
 * For a known compiler an edit to `scripts` keeps the build. Another compiler
 * may read more members, and a member that it reads would change unseen.
 *
 * 1. Record a project for the known compiler, and require its manifest projected.
 * 2. Record the same project for an unknown one, and require no projection.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder reads an authored report over a real project and fills the projections.
 * @evidence contracts/testing.md#independent-expectations The project has one manifest, and its path is a literal of the case.
 * @evidence contracts/testing.md#distinguishing-cases The two recordings differ in the line of the compiler alone.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder that starts no compiler.
 */
export function test_an_unknown_compiler_gets_no_manifest_projection(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "main.ts": "export {};",
      "package.json": '{"name":"app","scripts":{}}',
      "tsconfig.json": '{"files":["main.ts"]}',
    }),
  );
  const config = path.join(root, "tsconfig.json");
  const projected = (manifestLine: "7.1" | undefined): string[] => {
    const manifests: Record<string, string> = {};
    const contents = RuntimeInputContents.open(
      config,
      undefined,
      RuntimeInputProof.textCodec,
    );
    try {
      const proof = CompilerTraceObservations.observe({
        output: path.join(root, "main.ts"),
        configPaths: [config],
        configInputs: [],
        compilerArgs: [],
        contents,
        manifests,
        manifestLine,
      });
      assert.ok(proof);
    } finally {
      contents.close();
    }
    // A manifest may also lie above the temporary folder.
    return Object.keys(manifests).filter(
      (file) => path.dirname(file) === root,
    );
  };
  assert.deepEqual(projected("7.1"), [path.join(root, "package.json")]);
  assert.deepEqual(projected(undefined), []);
}
