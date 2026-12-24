import assert from "node:assert/strict";

import { copyToClipboard } from "../../../../packages/playground/src/react/internal/copyToClipboard";
import { fillTransformOptions } from "../../../../packages/playground/src/react/internal/fillTransformOptions";
import type { ITransformOptions } from "../../../../packages/playground/src/structures/ITransformOptions";
import { BASE_OPTIONS, makeFakeWorker } from "../internal/fakeWorker";

/**
 * Verifies the toolbar states what happened: a copy is confirmed only when the
 * clipboard took it, and an option is checked exactly when the compiler runs
 * it.
 *
 * A browser refuses the clipboard without permission and has none on plain
 * HTTP. A site may leave an option out, which the worker reads as on while an
 * unset checkbox shows off.
 *
 * 1. Copy to a clipboard that accepts, one that refuses, one that throws and none
 *    at all.
 * 2. Fill omitted, undefined, false and site-defined options, and compile with the
 *    original record to see whether the worker runs the transform.
 *
 * @evidence contracts/testing.md#behavioral-verification copyToClipboard resolves to whether writeText fulfilled and passes the exact text, and fillTransformOptions returns the complete record whose typia flag equals the transform call that the worker makes for the original one.
 * @evidence contracts/testing.md#independent-expectations Outcomes follow from the authored clipboard doubles and from the documented defaults of ITransformOptions; the transform count comes from the worker, the other reader of the same record.
 * @evidence contracts/testing.md#distinguishing-cases A fulfilled against a rejected, a throwing and a missing clipboard; an omitted against an undefined, a false and a true flag; a site's own flag stays as given instead of gaining a default.
 * @evidence contracts/testing.md#execution-ownership This unit calls both helpers and a fake-booted worker in process with injected clipboards; React and a browser do not run.
 */
export const test_playground_controls_report_the_real_state =
  async (): Promise<void> => {
    const copied: string[] = [];
    assert.equal(
      await copyToClipboard("https://ttsc.dev/#a", {
        writeText: async (text) => void copied.push(text),
      }),
      true,
    );
    assert.deepEqual(copied, ["https://ttsc.dev/#a"]);
    assert.equal(
      await copyToClipboard("text", {
        writeText: () => Promise.reject(new Error("NotAllowedError")),
      }),
      false,
    );
    assert.equal(
      await copyToClipboard("text", {
        writeText: () => {
          throw new Error("detached document");
        },
      }),
      false,
    );
    assert.equal(await copyToClipboard("text", undefined), false);

    const rows: [
      options: ITransformOptions | undefined,
      expected: ITransformOptions,
    ][] = [
      [undefined, { typia: true, lint: true }],
      [{}, { typia: true, lint: true }],
      [
        { typia: undefined, lint: false },
        { typia: true, lint: false },
      ],
      [{ typia: false }, { typia: false, lint: true }],
      [
        { typia: true, custom: undefined, other: false },
        { typia: true, lint: true, custom: undefined, other: false },
      ],
    ];
    for (const [options, expected] of rows) {
      assert.deepEqual(fillTransformOptions(options), expected);
      const { service, record } = makeFakeWorker(BASE_OPTIONS, {});
      await service.compile({ source: "", options });
      assert.equal(record.plugin.length === 1, expected.typia);
    }
  };
