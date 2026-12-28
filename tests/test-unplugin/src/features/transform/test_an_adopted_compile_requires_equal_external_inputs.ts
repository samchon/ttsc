import assert from "node:assert/strict";
import path from "node:path";

import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { adoptedExternalInputMismatch } from "../../../../../packages/unplugin/src/core/transform/session/adoptedExternalInputMismatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that a published compile is adopted only while every input outside
 * its project is the one the publisher read.
 *
 * The identity of a compile names no outside file, so this comparison alone
 * keeps a worker from taking the output of another content or another file
 * behind the same name. The answer names the first input that differs, which
 * the refusal reports.
 *
 * 1. Compare the publisher's own record with itself.
 * 2. Change the content, the physical path, and the set of inputs in both
 *    directions, and compare the named path.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls adoptedExternalInputMismatch on complete records of a publisher and an adopter.
 * @evidence contracts/testing.md#independent-expectations Each row changes one authored entry, and that entry's path is the expected answer.
 * @evidence contracts/testing.md#distinguishing-cases Equal records answer nothing. Changed content, a changed physical path, a missing input and one the publisher never recorded each name their path.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over literal records; it reads no file and starts no process.
 */
export function test_an_adopted_compile_requires_equal_external_inputs(): void {
  const rows = new TestFailureLedger();
  const helper = path.resolve("/outside/helper.ts");
  const other = path.resolve("/outside/other.ts");
  const publication: TtscSharedCompilePublication = {
    externalInputHashes: { [helper]: "hash" },
    externalInputRealpaths: { [helper]: path.resolve("/real/helper.ts") },
    result: {
      type: "success",
      typescript: {},
    } as unknown as TtscSharedCompilePublication["result"],
    scratchDirectory: path.resolve("/scratch"),
  };
  const current = {
    hashes: { ...publication.externalInputHashes },
    realpaths: { ...publication.externalInputRealpaths },
  };
  for (const [label, changed, expected] of [
    ["equal records", current, undefined],
    ["content", { ...current, hashes: { [helper]: "edited" } }, helper],
    [
      "physical identity",
      { ...current, realpaths: { [helper]: path.resolve("/moved/helper.ts") } },
      helper,
    ],
    ["a missing input", { ...current, hashes: {} }, helper],
    [
      "an input the publisher never recorded",
      { ...current, hashes: { ...current.hashes, [other]: "hash" } },
      other,
    ],
  ] as const)
    rows.row(label, () =>
      assert.equal(
        adoptedExternalInputMismatch(publication, changed),
        expected,
      ),
    );
  rows.throwIfFailed("an adopted compile was judged by a wrong input");
}
