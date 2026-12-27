import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies watch retries import readings until a fingerprint and a successful
 * read agree. A missed name can release its package watch (samchon/ttsc#3068).
 *
 * 1. Replace the import under an absent or empty fingerprint in both readers.
 * 2. Restore a missing file with the same reported fingerprint. A later change
 *    with that fingerprint must reuse the successful reading.
 * 3. Drop an installed member while the first member answers the whole query.
 *    Bring the old member back and require a fresh answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The two readers answer from files in a test-owned directory across consecutive requests.
 * @evidence contracts/testing.md#independent-expectations The literals written below determine the answers. An unreadable declaration conservatively names both candidates.
 * @evidence contracts/testing.md#distinguishing-cases Missing evidence, a failed read, a successful hit and an early return exercise different cache decisions.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with no watcher or subprocess.
 */
export function test_watch_import_names_require_a_successful_reading(): void {
  const root = TestProject.tmpdir("ttsc-import-readings-");
  const source = path.join(root, "main.ts");
  const folder = path.join(root, "node_modules", "dep");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "index.d.ts");
  const sources = new Map([["source", source]]);
  const members = new Map([["member", file]]);
  const write = (name: string): void => {
    for (const location of [source, file])
      fs.writeFileSync(location, `import "${name}";\n`);
  };
  const results: string[][] = [];
  for (const stamp of [undefined, "", "stable"]) {
    const installed = new InstalledNames();
    const scan = new SilentImportScan();
    const read = (): string[] => [
      scan.read(
        sources,
        () => stamp,
        () => false,
      ),
      ...installed.among(["first", "next"], members, () => stamp),
    ];
    if (stamp === "stable") {
      fs.rmSync(source);
      fs.rmSync(file);
      results.push(read());
    }
    write("first");
    results.push(read());
    write("next");
    results.push(read());
  }
  const installed = new InstalledNames();
  const ask = (files: ReadonlyMap<string, string>): string[] => [
    ...installed.among(["next"], files, () => "stable"),
  ];
  results.push(ask(members));
  const other = path.join(folder, "other.d.ts");
  fs.writeFileSync(other, 'import "next";\n');
  const replacement = new Map([
    ["other", other],
    ["source", source],
  ]);
  results.push(ask(replacement));
  write("first");
  results.push(ask(members));
  assert.deepEqual(results, [
    ["first", "first"],
    ["next", "next"],
    ["first", "first"],
    ["next", "next"],
    ["", "first", "next"],
    ["first", "first"],
    ["first", "first"],
    ["next"],
    ["next"],
    [],
  ]);
}
