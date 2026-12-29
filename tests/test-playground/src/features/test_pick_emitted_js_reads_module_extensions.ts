import assert from "node:assert/strict";

import { pickEmittedJS } from "../../../../packages/playground/src/compiler/pickEmittedJS";

/**
 * Verifies the emitted JavaScript of an `.mts` or `.cts` entry is found.
 *
 * TypeScript emits `.mjs` and `.cjs` for them. Only `.js` was looked for, so
 * the playground showed an empty success (samchon/ttsc#3623).
 *
 * 1. Offer the output of each entry beside another file and require the entry.
 * 2. Offer only another module file and require it, but no declaration or map.
 *
 * @evidence contracts/testing.md#behavioral-verification The picker returns the text of the expected key from authored output maps.
 * @evidence contracts/testing.md#independent-expectations TypeScript documents the output extension of each source extension.
 * @evidence contracts/testing.md#distinguishing-cases Three entry extensions have a `.js` file of the same name beside them where another one is expected; declarations and maps contrast with code.
 * @evidence contracts/testing.md#execution-ownership This unit calls one pure function in process.
 */
export const test_pick_emitted_js_reads_module_extensions = () => {
  for (const [entry, key] of [
    ["src/main.mts", "dist/main.mjs"],
    ["src/main.cts", "dist/main.cjs"],
    ["main.mts", "main.mjs"],
  ] as const)
    assert.equal(
      pickEmittedJS({ "a.js": "other", [key]: "entry" }, entry),
      "entry",
      `output of ${entry}`,
    );
  for (const key of ["x/other.mjs", "x/other.cjs"])
    assert.equal(
      pickEmittedJS(
        { "x/other.d.mts": "types", "x/other.mjs.map": "map", [key]: "code" },
        "src/main.mts",
      ),
      "code",
      key,
    );
  assert.equal(pickEmittedJS({ "x/other.d.mts": "types" }, "main.mts"), null);
};
