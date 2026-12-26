import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { resolveOwningProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveOwningProjectConfig";
import { workspaceReferenceDependencies } from "../../../../../packages/ttsc/src/launcher/internal/runtime/workspaceReferenceDependencies";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that both TypeScript separators reach the same nested projects. A
 * literal backslash on POSIX used to hide a project from all three readers
 * (#3323).
 *
 * 1. Reference a directory and then a custom JSON config with each separator.
 * 2. Require the nested owner and the package exposing TypeScript source.
 * 3. Replay a trace after editing the nested config and creating a missing one.
 *
 * @evidence contracts/testing.md#behavioral-verification Real project lookup, prebuild discovery and trace replay read the same temporary tree.
 * @evidence contracts/testing.md#independent-expectations Authored compiler lists give only the leaf ownership. The expected paths come from fixture names independent of reference syntax.
 * @evidence contracts/testing.md#distinguishing-cases A dotted directory contains a project. A directory ending in .json must never become a project by accident. Both spellings preserve present and absent inputs.
 * @evidence contracts/testing.md#execution-ownership A unit owns the files, trace and compiler replies. No process starts.
 */
export function test_project_reference_separators_preserve_nested_inputs(): void {
  for (const separator of ["\\", "/"]) {
    const leaf = JSON.stringify({
      compilerOptions: { composite: true },
      files: ["source.ts"],
    });
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "tsconfig.json": JSON.stringify({
          files: ["main.ts"],
          references: [
            { path: ["packages", "lib.v1"].join(separator) },
            { path: ["packages", "wrong.json"].join(separator) },
          ],
        }),
        "main.ts": "export {};",
        "packages/lib.v1/tsconfig.json": JSON.stringify({
          compilerOptions: { composite: true },
          files: [],
          references: [
            { path: ["..", "core", "build.json"].join(separator) },
            { path: ["..", "core", "later.json"].join(separator) },
          ],
        }),
        "packages/core/build.json": leaf,
        "packages/core/source.ts": "export {};",
        "packages/core/package.json": '{"exports":"./source.ts"}',
        "packages/wrong.json/tsconfig.json": "{}",
        "packages/wrong.json/package.json": '{"exports":"./wrong.ts"}',
        tsc: "",
      }),
    );
    const at = (file: string) => path.join(root, file);
    const config = at("tsconfig.json");
    const nested = at("packages/core/build.json");
    const later = at("packages/core/later.json");
    const owner = answerCommands(
      ({ args }) => ({
        stdout: JSON.stringify({
          files: args[1] === nested ? ["./source.ts"] : [],
        }),
      }),
      () =>
        resolveOwningProjectConfig({
          binary: at("tsc"),
          file: at("packages/core/source.ts"),
          tsconfig: config,
        }),
    );
    assert.equal(
      owner,
      nested,
      separator === "\\"
        ? "backslash references lost the nested project owner"
        : "slash references lost the nested project owner",
    );
    assert.deepEqual(workspaceReferenceDependencies(config, []), [nested]);

    const session = () =>
      RuntimeInputContents.open(config, undefined, RuntimeInputProof.textCodec);
    const contents = session();
    const capture = () => {
      try {
        const proof = CompilerTraceObservations.observe({
          output: at("main.ts"),
          configPaths: [config],
          configInputs: [],
          compilerArgs: [],
          contents,
          manifestLine: "7.1",
        });
        assert.ok(proof);
        return proof;
      } finally {
        contents.close();
      }
    };
    const proof = capture();
    const replay = () => {
      const current = session();
      try {
        return RuntimeInputProof.replay(proof, at("emit"), current);
      } finally {
        current.close();
      }
    };
    assert.equal(replay(), undefined);
    fs.writeFileSync(nested, "{}");
    assert.equal(replay(), nested);
    fs.writeFileSync(nested, leaf);
    fs.writeFileSync(later, "{}");
    assert.equal(replay(), later);
  }
}
