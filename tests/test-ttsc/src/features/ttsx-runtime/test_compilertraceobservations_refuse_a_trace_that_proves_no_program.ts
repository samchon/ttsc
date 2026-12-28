import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a compiler report that names no whole Program proves nothing.
 *
 * A record taken from half a report would let a later run reuse the emit after
 * an input it never named has changed.
 *
 * 1. Record a complete report of a project with a missing reference.
 * 2. Leave its list out, let it list a file that it denies or that nobody wrote,
 *    and restate the types on the command line, whose values only the compiler
 *    can tell.
 * 3. Write the reference, once whole, once broken and once with a content mapper,
 *    whose source extensions nobody knows.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder reads authored reports over a real project.
 * @evidence contracts/testing.md#independent-expectations The missing folder and config are literals of the project.
 * @evidence contracts/testing.md#distinguishing-cases Every refused report differs from the accepted one in one line or one argument, and every refused reference from the accepted one in its text.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder that starts no compiler.
 */
export function test_compilertraceobservations_refuse_a_trace_that_proves_no_program(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({ "main.ts": "export {};" }),
  );
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const config = at("tsconfig.json");
  const main = at("main.ts");
  fs.writeFileSync(
    config,
    JSON.stringify({
      files: ["main.ts"],
      references: [{ path: "./gone" }],
    }),
  );
  const observe = (
    output: readonly string[],
    compilerArgs: readonly string[] = [],
  ) => {
    const contents = RuntimeInputContents.open(
      config,
      undefined,
      RuntimeInputProof.textCodec,
    );
    try {
      return CompilerTraceObservations.observe({
        compilerArgs,
        configInputs: [],
        configPaths: [config],
        contents,
        manifestLine: "7.1",
        output: output.join("\n"),
      });
    } finally {
      contents.close();
    }
  };
  const denied = `File '${at("other.ts")}' does not exist.`;
  const proof = observe([denied, main]);
  assert.ok(proof);
  assert.equal(proof[main]?.readFile?.ok, true);
  assert.equal(proof[at("other.ts")]?.fileExists, false);
  assert.equal(proof[at("gone")]?.directoryExists, false);
  assert.equal(proof[at("gone/tsconfig.json")]?.fileExists, false);

  const ledger = new TestFailureLedger();
  for (const [name, output, compilerArgs] of [
    ["an empty report", [], []],
    ["a report without its list", [denied], []],
    [
      "a listed file that does not exist",
      [`File '${main}' does not exist.`, main],
      [],
    ],
    ["a listed file that nobody wrote", [denied, at("unwritten.ts"), main], []],
    ["restated types", [denied, main], ["--types", "node"]],
  ] as const)
    ledger.row(name, () =>
      assert.equal(observe(output, compilerArgs), undefined),
    );

  fs.mkdirSync(at("gone"));
  for (const [name, text, recorded] of [
    ["a readable reference", '{"include":["src"]}', true],
    ["a reference that nobody can read", "{", false],
    [
      "a reference whose mapper may take any extension",
      '{"include":["src"],"contentMappers":[{"package":"mapper"}]}',
      false,
    ],
  ] as const)
    ledger.row(name, () => {
      fs.writeFileSync(at("gone/tsconfig.json"), text);
      assert.equal(observe([main]) !== undefined, recorded);
    });
  ledger.throwIfFailed("an incomplete report was recorded");
}
