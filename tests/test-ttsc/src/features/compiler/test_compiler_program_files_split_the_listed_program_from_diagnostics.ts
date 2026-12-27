import assert from "node:assert/strict";
import path from "node:path";

import { CompilerProgramFiles } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerProgramFiles";
import { appendBuildOutput } from "../../../../../packages/ttsc/src/compiler/internal/build/appendBuildOutput";

/**
 * Verifies a watch cycle reads its Program's membership from the compiler's own
 * `--listFiles` answer without losing any diagnostic text (#1865).
 *
 * The watch topology takes this list instead of starting a second compiler run,
 * so every listed path must be kept and every other line must stay in the
 * displayed output.
 *
 * 1. Mix absolute diagnostics in both formats with a file whose name contains a
 *    position (#3550). Include color, both slash spellings and mixed endings.
 * 2. Check the members against the compiler's count and preserve all other text.
 * 3. Require an output without listed files to yield none, and a merged build
 *    result to keep the later phase's list.
 *
 * @evidence contracts/testing.md#behavioral-verification CompilerProgramFiles.split runs on literal compiler output; the assertions catch a split that drops a listed file, takes a diagnostic line as a member, or loses or reorders displayed text, and appendBuildOutput must keep a reported list.
 * @evidence contracts/testing.md#independent-expectations Expected members are the absolute lines written into the input, resolved by path.resolve; expected remaining text is the input without exactly those lines.
 * @evidence contracts/testing.md#distinguishing-cases Absolute diagnostics and POSIX names with positions compete for membership. The count, negative control, continuation, summary and phase merging check both channels.
 * @evidence contracts/testing.md#execution-ownership A unit test calling the pure split and merge in process; no compiler runs.
 */
export function test_compiler_program_files_split_the_listed_program_from_diagnostics(): void {
  const first = path.resolve("project", "src", "main.ts");
  const second = path.resolve(
    "project",
    "src",
    path.sep === "/" ? "module(1,2): draft.ts" : "module(1,2) draft.ts",
  );
  const drive = first.toUpperCase().startsWith("D:") ? "E:" : "D:";
  const external =
    path.sep === "/"
      ? "/elsewhere/types.d.ts"
      : `${drive}\\elsewhere\\types.d.ts`;
  const diagnostics = [
    "src/main.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n",
    `${external}(3,1): error TS2300: Duplicate identifier 'value'.\n`,
    `${external}:3:4 - error TS2300: Duplicate identifier 'value'.\r\n`,
    `${external}:5:6 - \x1b[91merror\x1b[0m TS2300: Duplicate.\n`,
    `  ${external}\n`,
    "src/main.ts:1:14 - error TS2322: Type 'string' is not assignable to type 'number'.\n",
    "  1 export const value: number = 'text';\n",
    "\n",
    "Found 5 errors in 2 files.\n",
    "Files:  2\r\n",
  ];
  const output = [
    diagnostics[0]!,
    `${first}\n`,
    diagnostics[1]!,
    diagnostics[2]!,
    diagnostics[3]!,
    `${second.split(path.sep).join("/")}\r\n`,
    ...diagnostics.slice(4),
  ].join("");
  const split = CompilerProgramFiles.split(output);
  assert.deepEqual(split.files, [first, second], "listed membership changed");
  assert.equal(split.rest, diagnostics.join(""));
  const run = { files: split.files, status: 2, stdout: output };
  assert.ok(CompilerProgramFiles.known(run));
  assert.ok(!CompilerProgramFiles.known({ ...run, files: [first] }));

  const none = CompilerProgramFiles.split(diagnostics.join(""));
  assert.deepEqual(none.files, []);
  assert.equal(none.rest, diagnostics.join(""));

  const empty = { diagnostics: [], status: 0, stderr: "", stdout: "" };
  assert.deepEqual(
    appendBuildOutput({ ...empty, programFiles: [first] }, empty).programFiles,
    [first],
  );
  assert.deepEqual(
    appendBuildOutput(
      { ...empty, programFiles: [first] },
      { ...empty, programFiles: [second] },
    ).programFiles,
    [second],
  );
  assert.equal(appendBuildOutput(empty, empty).programFiles, undefined);
}
