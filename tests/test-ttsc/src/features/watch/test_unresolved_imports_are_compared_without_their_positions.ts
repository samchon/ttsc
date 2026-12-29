import assert from "node:assert/strict";

import { unresolvedImportsOf } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportsOf";
import type { ITtscCompilerDiagnostic } from "../../../../../packages/ttsc/src/structures/ITtscCompilerDiagnostic";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the text for the imports a build could not resolve changes only with
 * those imports.
 *
 * The watch asks the compiler where it looked whenever the text changes, so a
 * position in it would ask again at every edit above an import
 * (samchon/ttsc#2231).
 *
 * 1. Move two unresolved imports down their file: the text stays. Remove one of
 *    them: it changes.
 * 2. Report each other kind of missing file: the text names it.
 * 3. Report a type error alone: the text is empty.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader takes authored diagnostics.
 * @evidence contracts/testing.md#independent-expectations The codes come from the compiler's own table of messages, and the imports carry a localized text without a path.
 * @evidence contracts/testing.md#distinguishing-cases The same imports at another position against fewer imports; five codes of a missing file against the code of a type error.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored records; no compiler, file or watcher is involved.
 */
export function test_unresolved_imports_are_compared_without_their_positions(): void {
  const ledger = new TestFailureLedger();
  const diagnostic = (
    code: number,
    messageText: string,
    start?: number,
  ): ITtscCompilerDiagnostic => ({
    category: "error",
    code,
    file: "/project/src/main.ts",
    messageText,
    ...(start === undefined ? {} : { start }),
  });
  const missing = (start: number, ...names: string[]): string =>
    unresolvedImportsOf(
      names.map((name) =>
        diagnostic(2307, `${name}: 모듈을 찾을 수 없습니다.`, start),
      ),
    );

  ledger.row("an edit above moves nothing", () =>
    assert.equal(
      missing(0, "shared", "absent"),
      missing(40, "shared", "absent"),
    ),
  );
  ledger.row("an import that resolves moves it", () =>
    assert.notEqual(missing(0, "shared", "absent"), missing(0, "shared")),
  );
  for (const [code, name] of [
    [2664, "an augmentation of a missing module"],
    [2665, "an augmentation of an untyped module"],
    [7016, "a module without declarations"],
    [6053, "a missing referenced file"],
    [6231, "a missing reference without an extension"],
  ] as const)
    ledger.row(`${name} is waited for`, () =>
      assert.notEqual(unresolvedImportsOf([diagnostic(code, name)]), ""),
    );
  ledger.row("a type error waits for nothing", () =>
    assert.equal(unresolvedImportsOf([diagnostic(2322, "type")]), ""),
  );
  ledger.throwIfFailed("the text of unresolved imports failed");
}
