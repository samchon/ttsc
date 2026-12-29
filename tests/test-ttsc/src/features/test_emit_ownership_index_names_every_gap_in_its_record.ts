import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EmitOwnershipIndex } from "../../../../packages/ttsc/src/compiler/internal/EmitOwnershipIndex";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the emit ownership index refuses a record that does not name exactly
 * one output for the source asked about, and accepts what only looks like
 * that.
 *
 * Faults planted in these checks survived every case (samchon/ttsc#2780).
 *
 * 1. Record a declaration beside the JavaScript of one source.
 * 2. Name a recorded output through a directory link inside the emit directory.
 * 3. Leave an output without a source, and give two outputs one source.
 * 4. Ask for a bundle that the emit directory does not hold.
 * 5. Hand over records of another shape.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained index is built over real directories and asked for a source; its answer or its refusal is the observation.
 * @evidence contracts/testing.md#independent-expectations The authored record says which output belongs to which source, so each answer follows from the row alone.
 * @evidence contracts/testing.md#distinguishing-cases A declaration and a linked spelling are accepted beside a missing source, a second output and an absent bundle, which are refused for different reasons. A malformed record is refused before a source is asked about.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the temporary tree, and no compiler or process runs.
 */
export function test_emit_ownership_index_names_every_gap_in_its_record(): void {
  const root = fs.realpathSync.native(TestProject.tmpdir("ownership-gaps-"));
  const source = path.join(root, "main.ts");
  const emit = path.join(root, "emit");
  const lib = path.join(emit, "lib");
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(source, "");
  for (const name of ["main.js", "main.d.ts", "other.js"])
    fs.writeFileSync(path.join(lib, name), "");
  fs.symlinkSync(lib, path.join(emit, "linked"), "junction");
  const find = (
    outputs: string[],
    emittedSources: Record<string, string[]>,
  ): string | null =>
    new EmitOwnershipIndex({
      emitDir: emit,
      rootDir: root,
      outputs,
      emittedSources: Object.fromEntries(
        Object.entries(emittedSources).map(([name, sources]) => [
          path.join(emit, name),
          sources,
        ]),
      ),
    }).find(source);
  const main = path.join(lib, "main.js");

  assert.equal(
    find(["lib/main.js", "lib/main.d.ts"], {
      "lib/main.d.ts": [source],
      "lib/main.js": [source],
    }),
    main,
    "a declaration is no second output, whether or not it is recorded",
  );
  assert.equal(
    find(["lib/main.js", "lib/main.d.ts"], { "lib/main.js": [source] }),
    main,
    "a declaration needs no source",
  );
  assert.equal(
    find(["lib/main.js"], { "linked/main.js": [source] }),
    main,
    "a linked spelling names the recorded file",
  );
  assert.throws(
    () => find(["lib/main.js", "lib/other.js"], { "lib/main.js": [source] }),
    /written output has no provenance entry: .*other\.js/,
  );
  assert.throws(
    () =>
      find(["lib/main.js", "lib/other.js"], {
        "lib/main.js": [source],
        "lib/other.js": [source],
      }),
    /ownership is ambiguous/,
  );
  assert.throws(
    () =>
      new EmitOwnershipIndex({
        emitDir: emit,
        rootDir: root,
        bundledOutputs: true,
        emittedSources: { [main]: [source] },
      }),
    /admitted runtime output bundle is missing/,
  );

  // The record comes from a native program, so its shape is not certain.
  for (const [name, record, reason] of [
    ["a list", [], /invalid emitted-source provenance record/],
    ["null", null, /invalid emitted-source provenance record/],
    [
      "a relative output",
      { "lib/main.js": [source] },
      /invalid emitted-source provenance record/,
    ],
    [
      "a source without a list",
      { [main]: source },
      /invalid emitted-source provenance record/,
    ],
    [
      "a relative source",
      { [main]: ["main.ts"] },
      /invalid physical source in emitted-source provenance/,
    ],
    [
      "a source that is no path",
      { [main]: [1] },
      /invalid physical source in emitted-source provenance/,
    ],
  ] as [string, unknown, RegExp][])
    assert.throws(
      () =>
        new EmitOwnershipIndex({
          emitDir: emit,
          rootDir: root,
          outputs: ["lib/main.js"],
          emittedSources: record as Record<string, string[]>,
        }),
      reason,
      name,
    );
}
