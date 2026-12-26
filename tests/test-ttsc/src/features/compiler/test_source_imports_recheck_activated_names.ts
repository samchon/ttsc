import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an import newly activated by an edit asks the compiler even
 * when the previous scan saw the same name in prose (#3360).
 *
 * 1. Record a speculative name with no matching Program member.
 * 2. Activate the same name, sometimes at the same offset or beside a duplicate.
 * 3. Change only the body, then return to the original prose.
 *
 * @evidence contracts/testing.md#behavioral-verification The pre-emit decision and the key given to the unresolved watch both come from scans of one edited member.
 * @evidence contracts/testing.md#independent-expectations The previous Program saw no real import. A later declaration needs its own answer. An edit after it changes no lookup.
 * @evidence contracts/testing.md#distinguishing-cases Cases cover block comments, quoted prose, identical offsets, a surviving duplicate and an unchecked dynamic import.
 * @evidence contracts/testing.md#execution-ownership One unit owns its source and both scans. No watch or compiler process starts.
 */
export function test_source_imports_recheck_activated_names(): void {
  const root = TestProject.tmpdir("ttsc-activated-");
  const file = path.join(root, "main.ts");
  const target = path.join(root, "new");
  const files = new Map([[file, file]]);
  const change = { changed: [file], complete: true } as const;
  const effect = 'import "./new";';
  const comment = `/* ${effect} */`;
  for (const [before, after, unchecked] of [
    [comment, effect, false],
    [`const note = "import //"; ${comment}`, effect, false],
    [`const note = '${effect}';`, effect, false],
    [comment, `   ${effect}   `, false],
    [`${comment} ${comment}`, `${comment}    ${effect}   `, false],
    ['/* import("./new"); */', '   import("./new");   ', true],
  ] as const) {
    const joining = new JoiningSourceScan();
    const silent = new SilentImportScan();
    const scan = (text: string) => {
      fs.writeFileSync(file, text);
      const joins = joining.joins(change, [file]);
      const names = silent.read(
        files,
        () => text,
        () => unchecked,
      );
      return { joins, names, key: silent.lookupKey };
    };
    const earlier = scan(before);
    const active = scan(after);
    assert.equal(active.joins, true, "an activated module skipped the listing");
    assert.equal(active.names, target);
    assert.notEqual(active.key, earlier.key, before);
    assert.deepEqual(scan(`${after}\nexport const n = 1;`), {
      ...active,
      joins: false,
    });
    assert.deepEqual(scan(before), earlier);
    assert.deepEqual(scan(before), { ...earlier, joins: false });
    assert.deepEqual(scan(after), active);
    assert.equal(joining.joins(change, [file, target + ".ts"]), false);
  }
}
