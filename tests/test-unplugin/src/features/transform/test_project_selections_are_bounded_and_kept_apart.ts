import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveProjectSelection } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveProjectSelection";
import { PROJECT_SELECTION_ENTRIES } from "../../../../../packages/unplugin/src/core/tsconfig/PROJECT_SELECTION_ENTRIES";
import { readProjectSelectionEntry } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectSelectionEntry";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the kept project selections hold 256 configs at most, drop the one
 * unused for longest, and never mix two packages.
 *
 * A dev server lives for days and may visit every package of a large
 * repository, so a map without a bound grows with each of them.
 *
 * 1. Select the projects of two sibling packages, and read the output directory of
 *    each.
 * 2. Fill the map to its bound, and ask for the oldest entry again.
 * 3. Add one more, and assert the untouched oldest entry alone is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification resolveProjectSelection and readProjectSelectionEntry run over real configs, and the kept entries are inspected.
 * @evidence contracts/testing.md#independent-expectations Each package names its own output directory. The documented bound is 256 entries, and a use renews an entry.
 * @evidence contracts/testing.md#distinguishing-cases Two packages with different configs, the full map against one entry more, and a renewed entry against an untouched one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary repository. It empties the shared map before and after its own entries.
 */
export function test_project_selections_are_bounded_and_kept_apart(): void {
  const root = TestProject.createProject({
    "packages/a/tsconfig.json": JSON.stringify({
      include: ["src"],
      compilerOptions: { outDir: "dist-a" },
    }),
    "packages/a/src/index.ts": "export const a = 1;\n",
    "packages/b/tsconfig.json": JSON.stringify({
      include: ["lib"],
      compilerOptions: { outDir: "dist-b" },
    }),
    "packages/b/lib/index.ts": "export const b = 2;\n",
    "oldest/tsconfig.json": JSON.stringify({ include: ["src"] }),
  });
  const configOf = (directory: string): string =>
    path.join(root, directory, "tsconfig.json");
  const [first, second, oldest] = [
    configOf("packages/a"),
    configOf("packages/b"),
    configOf("oldest"),
  ];
  const ledger = new TestFailureLedger();
  for (const [source, config, output] of [
    ["packages/a/src/index.ts", first, "packages/a/dist-a"],
    ["packages/b/lib/index.ts", second, "packages/b/dist-b"],
  ] as const)
    ledger.row(source, () => {
      assert.equal(
        resolveProjectSelection(path.join(root, source)).tsconfig,
        config,
      );
      assert.equal(
        readProjectSelectionEntry(config).policy.directoryExclusionOrigins
          ?.outDir,
        path.join(root, output),
      );
    });
  const kept = (config: string): boolean =>
    PROJECT_SELECTION_ENTRIES.has(path.resolve(config));
  PROJECT_SELECTION_ENTRIES.clear();
  try {
    ledger.row("the bound", () => {
      readProjectSelectionEntry(first);
      readProjectSelectionEntry(oldest);
      const entry = PROJECT_SELECTION_ENTRIES.get(path.resolve(oldest))!;
      // The entries between stand under paths nothing asks for.
      for (let index = 0; index < 254; index += 1)
        PROJECT_SELECTION_ENTRIES.set(configOf(`between-${index}`), entry);
      readProjectSelectionEntry(first);
      assert.equal(PROJECT_SELECTION_ENTRIES.size, 256);
      assert.equal(kept(oldest), true, "a full map drops nothing");
      readProjectSelectionEntry(second);
      assert.equal(PROJECT_SELECTION_ENTRIES.size, 256);
      assert.deepEqual(
        [oldest, first, second].map(kept),
        [false, true, true],
        "one more drops the entry unused for longest",
      );
      assert.equal(
        fs.existsSync(oldest),
        true,
        "its config stands, so the bound alone dropped it",
      );
    });
  } finally {
    PROJECT_SELECTION_ENTRIES.clear();
  }
  ledger.throwIfFailed("the kept project selections");
}
