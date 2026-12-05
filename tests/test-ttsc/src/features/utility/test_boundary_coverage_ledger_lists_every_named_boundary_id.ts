import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies the boundary coverage ledger lists every boundary ID a migration
 * record names.
 *
 * The candidate runner and the receipt gate both read the ledger, so deleting a
 * boundary callback together with its ledger ID keeps CI green while a record
 * still cites that ID as an assertion owner.
 *
 * 1. Collect the backticked boundary IDs each campaign migration record cites.
 * 2. Collect the IDs the ledger plans on any boundary cell.
 * 3. Require every cited ID among the planned IDs.
 *
 * @evidence contracts/testing.md#behavioral-verification The test reads the tracked migration records and the same coverage ledger the candidate runner and receipt gate read.
 * @evidence contracts/testing.md#independent-expectations The records name the owners independently of the ledger; the ID grammar is fixed here rather than derived from the ledger's families.
 * @evidence contracts/testing.md#distinguishing-cases A cited dotted, utility or watch ID missing from every cell is reported; prose such as watch-mode outside backticks is not an ID; a planned capability skip still counts as listed because the receipt gate checks each cell's outcome.
 * @evidence contracts/testing.md#execution-ownership The ordinary test-ttsc runner owns this case; it reads checkout files only.
 */
export function test_boundary_coverage_ledger_lists_every_named_boundary_id(): void {
  const migration = fileURLToPath(
    new URL("../../../../test-e2e/migration/", import.meta.url),
  );
  const ledger = JSON.parse(
    fs.readFileSync(path.join(migration, "ci-coverage.json"), "utf8"),
  ) as { boundary: Record<string, { cases: { id: string }[] }> };
  const planned = new Set(
    Object.values(ledger.boundary).flatMap(({ cases }) =>
      cases.map(({ id }) => id),
    ),
  );
  const problems: string[] = [];
  let cited = 0;
  for (const record of fs
    .readdirSync(migration)
    .filter((name) => /^\d{4}-[\w-]+\.md$/.test(name))
    .sort())
    for (const [, id] of fs
      .readFileSync(path.join(migration, record), "utf8")
      .matchAll(
        /`((?:compiler|evidence|graph|metro|packaging|runtime|source|unplugin)\.[a-z0-9.-]+|utility\/[a-z0-9-]+|watch-[a-z0-9.-]+)`/g,
      )) {
      ++cited;
      if (!planned.has(id!))
        problems.push(`${record}: ${id} is not in the boundary ledger`);
    }
  assert.ok(cited !== 0, "No migration record cites a boundary ID");
  assert.deepEqual([...new Set(problems)], []);
}
