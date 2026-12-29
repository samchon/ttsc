import assert from "node:assert/strict";

import { OpenWork } from "../../../../utils/src/OpenWork";

/**
 * Verifies a command that hangs is named on one short line, with its folder.
 *
 * A script handed to `node -e` has many lines and thousands of characters, and
 * the log of a hung cell has to stay readable.
 *
 * 1. Name commands with and without arguments, and with and without a folder.
 * 2. Name a script of two lines, which becomes one.
 * 3. Name a script of a thousand characters, which is cut and marked.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls OpenWork.command with the arguments that a caller of node:child_process passes.
 * @evidence contracts/testing.md#independent-expectations The lines are literals; the length is 400 characters and the mark of the cut.
 * @evidence contracts/testing.md#distinguishing-cases A command line in one string, separate arguments, a folder, a line break and a long script differ.
 * @evidence contracts/testing.md#execution-ownership A pure function in process; no command starts.
 */
export function test_open_work_names_a_command_on_one_short_line(): void {
  assert.equal(
    OpenWork.command(["net", ["use", "Z:"], { cwd: "/work" }]),
    "net use Z: (in /work)",
  );
  assert.equal(OpenWork.command(["go version"]), "go version");
  assert.equal(
    OpenWork.command(["go version", { cwd: "/work" }]),
    "go version (in /work)",
  );
  assert.equal(OpenWork.command(["node", ["-e", "a;\n  b;"]]), "node -e a; b;");
  const long = OpenWork.command(["node", ["-e", "x".repeat(1_000)]]);
  assert.ok(long.startsWith("node -e xxx") && long.endsWith("x..."));
  assert.equal(long.length, 403);
}
