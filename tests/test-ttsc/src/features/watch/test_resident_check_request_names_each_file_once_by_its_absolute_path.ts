import assert from "node:assert/strict";
import path from "node:path";

import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { residentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/build/residentCheckRequest";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the request to a resident host names each changed file once by its
 * absolute path, and leaves out whatever says nothing.
 *
 * The host compares names as text. A second spelling of one file would be a
 * file that it does not know.
 *
 * 1. Give one file in three spellings, and another on both sides: each stands once
 *    in the request, and the given change stays as it was.
 * 2. Give empty lists, a false mark and a reload, which concerns the launcher
 *    alone: the request is empty.
 *
 * @evidence contracts/testing.md#behavioral-verification The real conversion turns a change into the request that goes to the host.
 * @evidence contracts/testing.md#independent-expectations The absolute paths are joined by the unit from the names behind the dots.
 * @evidence contracts/testing.md#distinguishing-cases The spellings hold a step back, a step in place and none. Empty and false members stand beside absent ones.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without a host or a file.
 */
export function test_resident_check_request_names_each_file_once_by_its_absolute_path(): void {
  const root = path.resolve("project");
  const json = path.join(root, "api", "openapi.json");
  const markdown = path.join(root, "docs", "spec.md");
  const ledger = new TestFailureLedger();

  ledger.row("several spellings", () => {
    const given = () => ({
      changed: [
        "docs/../api/openapi.json",
        json,
        "./docs/spec.md",
        "api/./openapi.json",
      ],
      external: ["./docs/spec.md", markdown],
      invalidate: false,
      reload: true,
    });
    const change = given();
    assert.deepEqual(residentCheckRequest(change, root), {
      changed: [json, markdown],
      external: [markdown],
    });
    assert.deepEqual(change, given(), "the given change was altered");
  });

  const silent: [string, ResidentCheckWatchChange][] = [
    ["empty lists", { changed: [], external: [], invalidate: false }],
    ["a reload", { reload: true }],
    ["nothing", {}],
  ];
  for (const [name, change] of silent)
    ledger.row(name, () =>
      assert.deepEqual(residentCheckRequest(change, root), {}),
    );

  ledger.throwIfFailed("a request differs from its change");
}
