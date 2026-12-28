import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestLint } from "../../../../utils/src/lint/TestLint";

/**
 * Verifies the lint fixture project keeps its source paths and selects JSX mode
 * only when a TSX source is included under `src/`.
 *
 * A TSX main source must keep its extension and enable JSX parsing. A
 * multi-file project makes the same decision across every source included under
 * `src/`, whatever separator the companion path used, while TS-only and
 * out-of-include files keep the non-JSX project shape.
 *
 * 1. Materialize default TS, default TSX, TS-companion, POSIX TSX-companion and
 *    Windows-separator TSX-companion projects.
 * 2. Read back the written files and the generated tsconfig.
 * 3. Assert only projects with an included TSX source select React JSX mode.
 *
 * @evidence contracts/testing.md#behavioral-verification TestLint.createProject writes real projects whose files and generated tsconfig compilerOptions.jsx are read back; React JSX is enabled only when a TSX source falls under the included src subtree.
 * @evidence contracts/testing.md#independent-expectations Literal source paths and authored project sources define the expected files and jsx setting; the test reads the actual generated config rather than checking repository configuration text.
 * @evidence contracts/testing.md#distinguishing-cases A TS main source, a TS companion and a TSX file outside src/ stay non-JSX, while a TSX main source and POSIX or backslash-separated TSX companions enable JSX; the main file is written at its own extension only.
 * @evidence contracts/testing.md#execution-ownership Directly calls the project-materialization helper; each generated project is cleaned in finally and no TestLint.run, compile or install is invoked.
 */
export function test_lint_fixture_project_selects_jsx_mode_for_included_tsx_sources(): void {
  const plain = "export const value = 1;\n";
  const second = "export const companion = 2;\n";
  const markup = "export const value = <div />;\n";
  const failures = new TestFailureLedger();
  for (const [name, options, jsx, written, absent] of [
    [
      "fixture-default-ts",
      { source: plain, sourcePath: "src/main.ts" },
      undefined,
      { "src/main.ts": plain },
      ["src/main.tsx"],
    ],
    [
      "fixture-default-tsx",
      { source: markup, sourcePath: "src/main.tsx" },
      "react-jsx",
      { "src/main.tsx": markup },
      ["src/main.ts"],
    ],
    [
      "fixture-ts-companion",
      {
        source: plain,
        sourcePath: "src/main.ts",
        extraSources: { "src/companion.ts": second, "outside.tsx": markup },
      },
      undefined,
      {
        "src/main.ts": plain,
        "src/companion.ts": second,
        "outside.tsx": markup,
      },
      ["src/src/companion.ts"],
    ],
    [
      "fixture-posix-tsx-companion",
      {
        source: plain,
        sourcePath: "src/main.ts",
        extraSources: { "src/companion.tsx": markup },
      },
      "react-jsx",
      { "src/main.ts": plain, "src/companion.tsx": markup },
      [],
    ],
    [
      "fixture-windows-tsx-companion",
      {
        source: plain,
        sourcePath: "src/main.ts",
        extraSources: { "src\\nested\\companion.tsx": markup },
      },
      "react-jsx",
      { "src/main.ts": plain, "src/nested/companion.tsx": markup },
      [],
    ],
  ] as [
    string,
    Omit<TestLint.IRunLintOptions, "name">,
    string | undefined,
    Record<string, string>,
    string[],
  ][])
    failures.row(name, () => {
      const project = TestLint.createProject({ name, ...options });
      try {
        const read = (relative: string): string =>
          fs.readFileSync(path.join(project.tmpdir, relative), "utf8");
        for (const [relative, text] of Object.entries(written))
          assert.equal(read(relative), text, relative);
        for (const relative of absent)
          assert.equal(
            fs.existsSync(path.join(project.tmpdir, relative)),
            false,
            relative,
          );
        const { compilerOptions } = JSON.parse(read("tsconfig.json"));
        assert.equal(compilerOptions.jsx, jsx);
      } finally {
        project.cleanup();
      }
    });
  failures.throwIfFailed("Fixture projects chose the wrong JSX mode.");
}
