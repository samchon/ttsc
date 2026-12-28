import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { prepareCaseSensitiveFixture } from "../../../../utils/src/prepareCaseSensitiveFixture";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies authored case-sensitive project declarations with actual identities.
 *
 * Native capability preparation preserves case-only twins when representable. A
 * refused collision proves identity and bytes remain unchanged; distinct-name
 * recovery still exercises the complete input and output role sequence.
 *
 * 1. Create the original case-distinct physical paths under measured capabilities.
 * 2. Preserve literal input and output roles and assert their live observer roots.
 * 3. Deliver authored byte changes through the actual source directory adapter.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual source topology retains the original exact/glob registration and project callback assertions using supplied notifications.
 * @evidence contracts/testing.md#independent-expectations Authored case-distinct paths, actual filesystem identities and literal compiler membership establish input and output expectations independently.
 * @evidence contracts/testing.md#distinguishing-cases Native case-distinct directory and file spellings separate authored inputs from predicted output twins. An exclusive native probe retains case-only twins where supported; observed EEXIST verifies identity and no mutation before distinct-name recovery executes every input/output role. Unavailable case-only coverage is reported, not certified.
 * @evidence contracts/testing.md#execution-ownership This source unit owns manually supplied project declarations and actual path/content decisions through recorded observers. No compiler process or native observer runs; the original platform capability operation remains actual.
 */
export const test_watch_topology_keeps_case_sensitive_inputs_outside_case_distinct_outputs =
  async (): Promise<void> => {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-project-input-output-project-"),
    );
    const source = path.join(root, "src", "main.ts");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "export const value = 1;\n", "utf8");

    const externalParent = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-project-input-output-external-"),
    );
    const { directory: external, caseDistinct } =
      prepareCaseSensitiveFixture(externalParent);
    const outputRoot = path.join(external, "Output");
    const inputRoot = path.join(
      external,
      caseDistinct ? "output" : "declared-input",
    );
    fs.mkdirSync(outputRoot);
    fs.mkdirSync(inputRoot);
    assert.notEqual(realpath(outputRoot), realpath(inputRoot));
    const exactRoot = path.join(external, "Exact");
    fs.mkdirSync(exactRoot);
    const { directory: exactDirectory, caseDistinct: exactCaseDistinct } =
      prepareCaseSensitiveFixture(exactRoot);
    const exactOutput = path.join(exactDirectory, "State.json");
    const exactInput = path.join(
      exactDirectory,
      exactCaseDistinct ? "state.json" : "declared-input.json",
    );
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          declaration: true,
          declarationDir: outputRoot,
          incremental: true,
          rootDir: "src",
          tsBuildInfoFile: exactOutput,
        },
        files: ["src/main.ts"],
      }),
      "utf8",
    );

    const exact = path.join(inputRoot, "nested", "evidence.md");
    const globRoot = path.join(inputRoot, "api");
    fs.mkdirSync(globRoot);
    const watch = new AuthoredTopology(root, () => [source]);
    try {
      watch.topology.refresh(false);
      watch.declare([exact, exactInput], [path.join(globRoot, "**", "*.json")]);
      assert.deepEqual(
        watch.inputRoots,
        [realpath(exactRoot), realpath(inputRoot)].sort(),
      );

      await watch.editInput(exact, "exact\n");
      await watch.editInput(exactInput, "case-distinct output\n");
      assert.equal(fs.existsSync(exactOutput), false);
      assert.deepEqual(
        await watch.edit(exactOutput, "predicted output\n"),
        [],
        "the actual output twin was reported",
      );
      assert.notEqual(realpath(exactInput), realpath(exactOutput));
      assert.equal(
        fs.readFileSync(exactInput, "utf8"),
        "case-distinct output\n",
      );
      await watch.editInput(path.join(globRoot, "openapi.json"), "{}\n");
    } finally {
      watch.close();
    }
  };

function realpath(location: string): string {
  return fs.realpathSync.native?.(location) ?? fs.realpathSync(location);
}
