import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilationSnapshot } from "../../../../../packages/ttsc/src/compiler/internal/CompilationSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an invocation removes the directory of its snapshot however it
 * ends, and never another one that lies there by then.
 *
 * The removal is recursive. A path alone does not prove that the directory is
 * still the one that was made, and a removal that fails must not hide the
 * failure of the invocation (samchon/ttsc#3660).
 *
 * 1. End an invocation with a value and with an error, and require the same
 *    outcome and no directory.
 * 2. Put another directory in its place, or none, before each end.
 * 3. Require both failures in the report and the other directory whole.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner makes, checks and removes a real directory; the case moves it through the file system alone.
 * @evidence contracts/testing.md#independent-expectations The value, the error and the content of the other directory are authored here.
 * @evidence contracts/testing.md#distinguishing-cases Its own, a replaced and a missing directory, each after a value and after an error.
 * @evidence contracts/testing.md#execution-ownership In-process file operations below the temporary folder of the unit; no process starts.
 */
export function test_compilation_snapshot_removes_only_its_own_directory(): void {
  const project = TestProject.tmpdir("ttsc-snapshot-owner-");
  const value = { status: 0 };
  const failure = new Error("the invocation failed");
  const ledger = new TestFailureLedger();
  for (const place of ["own", "replaced", "missing"] as const)
    for (const fails of [false, true])
      ledger.row(`${place}, ${fails ? "an error" : "a value"}`, () => {
        let directory = "";
        let outcome: unknown;
        try {
          outcome = CompilationSnapshot.run({}, project, [], (env) => {
            const document = env[CompilationSnapshot.ENV]!;
            directory = path.dirname(document);
            assert.equal(fs.existsSync(document), true);
            if (place !== "own") fs.renameSync(directory, `${directory}-kept`);
            if (place === "replaced") {
              fs.mkdirSync(directory);
              fs.writeFileSync(path.join(directory, "inputs.json"), "other");
            }
            if (fails) throw failure;
            return value;
          });
        } catch (error) {
          outcome = error;
        }
        if (place === "own") {
          assert.equal(outcome, fails ? failure : value);
          assert.equal(fs.existsSync(directory), false);
          return;
        }
        assert.ok(outcome instanceof AggregateError);
        assert.match(
          outcome.message,
          fails ? /snapshot and cleanup failed/ : /but snapshot cleanup failed/,
        );
        assert.equal(outcome.errors.length, 2);
        assert.equal(outcome.errors[0], fails ? failure : value);
        assert.equal(outcome.cause, fails ? failure : value);
        if (place === "replaced") {
          assert.match(String(outcome.errors[1]), /ownership changed/);
          assert.equal(
            fs.readFileSync(path.join(directory, "inputs.json"), "utf8"),
            "other",
          );
          fs.rmSync(directory, { recursive: true });
        }
        fs.rmSync(`${directory}-kept`, { recursive: true });
      });
  ledger.throwIfFailed("A snapshot directory had another end");
}
