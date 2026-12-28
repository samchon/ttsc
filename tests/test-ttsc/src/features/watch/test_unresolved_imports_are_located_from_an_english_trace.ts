import assert from "node:assert/strict";
import path from "node:path";

import { locateUnresolvedImports } from "../../../../../packages/ttsc/src/launcher/internal/watch/locateUnresolvedImports";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a watch asks for the compiler's trace in English, and takes the
 * files and the places of the unresolved imports from that one answer.
 *
 * The sentences of the trace are read, so a localized one would name no place.
 * An empty answer after a failure would leave the imports unwatched without any
 * error.
 *
 * 1. Answer with a script that is a file of the Program: the arguments ask for an
 *    English trace, and the script waits for no declarations.
 * 2. Answer with an error of a missing file, for a compiler that ran in another
 *    directory: the place is resolved from that one.
 * 3. Let the compiler fail: the caller hears of it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production question runs over a supplied listing, and the production reader takes its lines.
 * @evidence contracts/testing.md#independent-expectations The arguments follow the compiler's command line, and each place follows from the authored paths.
 * @evidence contracts/testing.md#distinguishing-cases A member against a missing file; a directory of the compiler other than that of the project; an answer against a failure.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no process, file or thread is involved.
 */
export function test_unresolved_imports_are_located_from_an_english_trace(): void {
  const root = path.resolve("workspace", "app");
  const project = {
    path: path.join(root, "config", "tsconfig.json"),
    root,
  } as Parameters<typeof locateUnresolvedImports>[0];
  const a = path.join(root, "a.ts");
  const script = path.join(root, "script.js");
  const ledger = new TestFailureLedger();
  ledger.row("a script of the Program waits for no declarations", () =>
    assert.deepEqual(
      locateUnresolvedImports(
        project,
        { binary: "chosen" },
        (selected, options, extra) => {
          assert.equal(selected, project);
          assert.equal(options.binary, "chosen");
          assert.deepEqual(extra, [
            "--traceResolution",
            "true",
            "--locale",
            "en",
          ]);
          return {
            files: [a, script],
            lines: [
              `======== Resolving module './script' from '${a}'. ========`,
              `File '${path.join(root, "script.d.ts")}' does not exist.`,
              `======== Module name './script' was successfully resolved to '${script}'. ========`,
              a,
              script,
            ],
          };
        },
      ),
      { files: [a, script], places: [] },
    ),
  );
  ledger.row("errors name files from the compiler's own directory", () =>
    assert.deepEqual(
      locateUnresolvedImports(
        project,
        { compilerArgsCwd: path.resolve("workspace", "caller") },
        () => ({
          files: [a],
          lines: [
            "../app/a.ts(1,22): error TS6053: File '../absent/b.ts' not found.",
          ],
        }),
      ).places,
      [{ kind: "file", path: path.resolve("workspace", "absent", "b.ts") }],
    ),
  );
  ledger.row("a failure is no empty answer", () =>
    assert.throws(
      () =>
        locateUnresolvedImports(project, {}, () => {
          throw new Error("no compiler");
        }),
      /no compiler/,
    ),
  );
  ledger.throwIfFailed("unresolved imports were not located");
}
