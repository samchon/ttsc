import assert from "node:assert/strict";

import { parseFlags } from "../../../../../packages/ttsc/src/flags/parseFlags";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import { parseTtsxCLI } from "../../../../../packages/ttsc/src/launcher/internal/parseTtsxCLI";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies both launchers hand on the tokens of the compiler as they were
 * written, because the compiler reads an option and its value by their places.
 *
 * A launcher that sorts, drops or takes one of them would change the build, or
 * would read the value of an option as the file to run.
 *
 * 1. Give ttsx compiler options and response files before an entry, and require
 *    the same list from the shared parser and from the parser of the launcher.
 * 2. Give both launchers a root folder, behind the file for ttsc, and require the
 *    pair and the file apart.
 *
 * @evidence contracts/testing.md#behavioral-verification The shared parser and the parsers of both launchers read each command line, and the case compares the whole lists they return.
 * @evidence contracts/testing.md#independent-expectations The expected list is the authored one, and the file is the only token that belongs to no option.
 * @evidence contracts/testing.md#distinguishing-cases Options alone, with a value, in a row, a response file alone and on either side of an option stand in the first table. `.` and `src` as root folders show that a value which looks like a path stays with its option. The given array is compared too, so a parser that takes tokens out of it fails.
 * @evidence contracts/testing.md#execution-ownership In-process over arrays in memory; no file is read and nothing is started.
 */
export function test_launchers_hand_on_the_compiler_tokens_in_their_order(): void {
  const ledger = new TestFailureLedger();
  const runtime = (argv: string[], flags: string[]): void => {
    const before = [...argv];
    const parsed = parseTtsxCLI(argv);
    assert.ok(parsed !== "help" && parsed !== "version");
    assert.deepEqual(parsed.tsgoFlags, flags);
    assert.equal(parsed.entry, "src/main.ts");
    assert.deepEqual(parsed.passthrough, []);
    assert.deepEqual(argv, before);
  };
  for (const flags of [
    ["--strict"],
    ["--outDir", "distx"],
    ["--declaration", "--declarationDir", "typesx"],
    ["--incremental", "--tsBuildInfoFile", "state/run.tsbuildinfo"],
    ["--outFile", "bundle.js"],
    ["--noEmit"],
    ["--emitDeclarationOnly", "--declaration"],
    ["--noEmit", "--emitDeclarationOnly", "--declaration"],
    ["@args.txt"],
    ["--target", "es2019", "@args.txt"],
    ["@args.txt", "--target", "es2019"],
  ]) {
    ledger.row(`the shared parser: ${flags.join(" ")}`, () => {
      const argv = [...flags, "src/main.ts"];
      const raw = parseFlags({
        argv,
        errorPrefix: "ttsx:",
        subcommand: "ttsx",
        forwardAfterFirstPositional: true,
        honorDoubleDashSeparator: true,
      });
      assert.deepEqual(raw.positional, ["src/main.ts"]);
      assert.deepEqual(raw.passthrough, flags);
      assert.deepEqual(raw.tail, []);
      assert.deepEqual(argv, [...flags, "src/main.ts"]);
    });
    ledger.row(`ttsx: ${flags.join(" ")}`, () =>
      runtime([...flags, "src/main.ts"], flags),
    );
  }
  for (const rootDir of [".", "src"]) {
    const flags = ["--rootDir", rootDir];
    ledger.row(`ttsx with the root ${rootDir}`, () =>
      runtime([...flags, "src/main.ts"], flags),
    );
    ledger.row(`ttsc with the root ${rootDir}`, () => {
      const argv = ["src/main.ts", ...flags];
      const build = parseTtscBuildArgs(argv);
      assert.deepEqual(build.files, ["src/main.ts"]);
      assert.deepEqual(build.passthrough, flags);
      assert.deepEqual(argv, ["src/main.ts", ...flags]);
    });
  }
  ledger.throwIfFailed("A launcher changed the tokens of the compiler");
}
