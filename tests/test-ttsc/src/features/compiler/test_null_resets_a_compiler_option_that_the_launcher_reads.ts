import assert from "node:assert/strict";

import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that `null` resets a compiler option that the launcher reads itself,
 * because the compiler reads the same token as a reset and a build would
 * otherwise write to a folder named `null`.
 *
 * 1. Reset each option alone, behind a value and before one. The last word wins.
 * 2. Reset a project and a folder behind a response file, whose tokens keep their
 *    places.
 * 3. Give `null` to an option that only ttsc defines, and as a part of one token.
 *    Both keep it as a value.
 *
 * @evidence contracts/testing.md#behavioral-verification The production parser of the command line answers, and the named fields of its result are compared.
 * @evidence contracts/testing.md#independent-expectations Each field is written by hand from the grammar of the compiler's command line.
 * @evidence contracts/testing.md#distinguishing-cases A switch, a folder, a count, a project and a watch option are each reset. `--cwd null` and `--outDir=null` look the same and reset nothing.
 * @evidence contracts/testing.md#execution-ownership A pure parser over literal tokens; nothing is read and nothing starts.
 */
export function test_null_resets_a_compiler_option_that_the_launcher_reads(): void {
  const ledger = new TestFailureLedger();
  for (const [args, expected] of [
    // 1. One option at a time.
    [["--noEmit", "null"], { emit: true }],
    [["--noEmit", "null", "--noEmit"], { emit: false }],
    [["--outDir", "null"], { passthrough: ["--outDir", "null"] }],
    [["--outDir", "dist", "--outDir", "null"], { outDir: undefined }],
    [
      ["--outDir", "null", "--outDir", "dist"],
      { outDir: "dist", passthrough: [] },
    ],
    [["--watch", "--watch", "null"], { watch: false }],
    [["--preserveWatchOutput", "null"], { preserveWatchOutput: false }],
    [["--quiet", "false", "--quiet", "null"], { quiet: true }],
    [
      ["--singleThreaded", "null", "--checkers", "2", "--checkers", "null"],
      { checkers: undefined, passthrough: [], singleThreaded: false },
    ],
    [["--noEmit", "null", "main.ts"], { files: ["main.ts"], passthrough: [] }],

    // 2. Behind a response file.
    [
      ["@args.txt", "-p", "null", "--outDir", "null"],
      {
        compilerProjectSelections: [{ passthroughIndex: 3, value: "" }],
        passthrough: ["--outDir", "null", "@args.txt"],
        tsconfig: undefined,
      },
    ],

    // 3. No reset.
    [["--cwd", "null"], { cwd: "null" }],
    [["--outDir=null"], { outDir: "null" }],
  ] as const)
    ledger.row(args.join(" "), () => {
      const parsed: Record<string, unknown> = parseTtscBuildArgs(args);
      for (const [name, value] of Object.entries(expected))
        assert.deepEqual(parsed[name], value, name);
    });
  ledger.throwIfFailed("An option was reset wrongly");
}
