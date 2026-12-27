import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a trailing resolution mode belongs to the import answer (#3541).
 *
 * 1. Keep one conditional target in a fixed Program.
 * 2. Change only the last import's mode, then only the body.
 * 3. Restore the first mode and repeat it.
 * 4. Write the mode as an unfamiliar expression, and require a question for its
 *    change too.
 *
 * @evidence contracts/testing.md#behavioral-verification The two watch scans read successive versions of one source and return the listing decision and silent lookup key.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's GetResolutionModeOverride selects import or require. The former can bring in a new file. A body edit selects neither.
 * @evidence contracts/testing.md#distinguishing-cases Declarations, re-exports and import types put attributes after the last name. Comments, escaped text and the reverse edit exercise the prefix boundary.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export over a temporary tree with no compiler process.
 */
export function test_source_imports_track_resolution_attributes(): void {
  const root = TestProject.createProject({
    "main.ts": "",
    "node_modules/dep/package.json": JSON.stringify({
      exports: { import: "./i.d.mts", require: "./r.d.cts" },
    }),
    "node_modules/dep/i.d.mts": "export type T = 0;",
    "node_modules/dep/r.d.cts": "export type T = 1;",
  });
  const file = path.join(root, "main.ts");
  const members = [file, path.join(root, "node_modules", "dep", "r.d.cts")];
  const files = new Map(members.map((member) => [member, member]));
  /** Read successive versions of one source in one pair of scans. */
  const reader = (pattern: string) => {
    const joining = new JoiningSourceScan();
    const silent = new SilentImportScan();
    return (mode: string, body = 0) => {
      const text = pattern.replace("MODE", JSON.stringify(mode));
      const source = `${text}\nconst n = ${body};`;
      fs.writeFileSync(file, source);
      const list = joining.joins({ changed: [file], complete: true }, members);
      const names = silent.read(
        files,
        () => source,
        () => true,
      );
      assert.equal(names, "dep");
      return { key: silent.lookupKey, list };
    };
  };
  for (const pattern of [
    'import type { T } from "dep" with { "resolution-mode": MODE };',
    'export type { T } from "dep" /* } */ with { "resolution-mode": MODE };',
    'import type { T } from "dep" with { /* from "dep" */ "resolution-mode": MODE };',
    'type T = import("dep", { with: { "resolution-mode": /* } */ MODE } }).T;',
    'type T = import("dep", { with: { "resolution\\u002dmode": MODE } }).T;',
  ]) {
    const edit = reader(pattern);
    const first = edit("require");
    const next = edit("import");
    assert.deepEqual(
      [first.list, next.list, first.key !== next.key],
      [true, true, true],
      "the last mode reused the previous import answer",
    );
    assert.deepEqual(edit("import", 1), { ...next, list: false });
    assert.deepEqual(edit("require"), first);
    assert.deepEqual(edit("require", 2), { ...first, list: false });
  }

  // The scan cannot read past the parenthesis, so the rest of the source
  // belongs to the answer.
  const edit = reader(
    'import type { T } from "dep" with { "resolution-mode": (MODE) };',
  );
  const first = edit("require");
  const next = edit("import");
  assert.deepEqual(
    [first.list, next.list, first.key !== next.key],
    [true, true, true],
    "an unfamiliar mode reused the previous import answer",
  );
}
