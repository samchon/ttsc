import assert from "node:assert/strict";
import path from "node:path";

import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the scan of a watch keeps no import of a source that the compiler
 * checks, because the check reports them all and nearly every source of a
 * project is such a one (samchon/ttsc#2895, samchon/ttsc#3069).
 *
 * 1. Scan a checked source with a hundred imports, and require that none is kept.
 * 2. Stop checking it and require every name, then check it again and require
 *    that none is kept.
 * 3. Stop checking it once more, and require every name again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scan reads a written source; its answers are compared, and so is all that it holds between two questions.
 * @evidence contracts/testing.md#independent-expectations The names are those written into the source.
 * @evidence contracts/testing.md#distinguishing-cases Only the checking changes between the questions. The judge of an empty state refuses the state of the unchecked source.
 * @evidence contracts/testing.md#execution-ownership The unit owns one temporary folder; no process or watcher starts.
 */
export function test_silent_import_scan_keeps_no_import_of_a_checked_source(): void {
  const root = TestProject.tmpdir("ttsc-silent-kept-");
  const names = Array.from({ length: 100 }, (_, index) => `at-${index}`);
  TestProject.writeFiles(root, {
    "folder/checked.ts": names
      .map((name) => `import { a } from "./${name}";\n`)
      .join(""),
  });
  const file = path.join(root, "folder", "checked.ts");
  const files = new Map([["checked", file]]);
  const scan = new SilentImportScan();
  const scanned = (unchecked: boolean): string =>
    scan.read(
      files,
      () => "1",
      () => unchecked,
    );
  const nothingKept = (when: string): void => {
    assert.deepEqual(
      [...scan["sources"].values()],
      [
        {
          file,
          fingerprint: "1",
          imports: undefined,
          key: "checked",
          names: [],
          paths: undefined,
          plain: true,
          silent: false,
        },
      ],
      `imports stayed ${when}`,
    );
    assert.deepEqual(
      [scan["text"], scan.lookupKey, scan.referenceFiles],
      ["", "", []],
    );
  };
  const all = names.map((name) => path.join(root, "folder", name)).sort();

  assert.equal(scanned(false), "");
  nothingKept("of a checked source");
  assert.deepEqual(scanned(true).split("\n"), all);
  assert.throws(() => nothingKept("while unchecked"), /imports stayed/);
  assert.equal(scanned(false), "");
  nothingKept("after checking resumed");
  assert.deepEqual(scanned(true).split("\n"), all);
}
