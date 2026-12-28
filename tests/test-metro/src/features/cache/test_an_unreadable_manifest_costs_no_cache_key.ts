import assert from "node:assert/strict";

import { manifestVersion } from "../../../../../packages/metro/src/core/manifestVersion";

/**
 * Verifies the version in Metro's cache key is `"0"` when the adapter's own
 * manifest cannot be read, instead of a failure.
 *
 * Metro asks for the key before it transforms anything. A failure there ends a
 * build that needs nothing else from the manifest.
 *
 * 1. Read a manifest that names its version.
 * 2. Read one that names none, one that is empty, and one that cannot be loaded.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function that the key takes its version from answers for each manifest.
 * @evidence contracts/testing.md#independent-expectations The version is authored, and `"0"` is the answer of version 0.41.2.
 * @evidence contracts/testing.md#distinguishing-cases A readable manifest is told from three that give no version, of which one throws.
 * @evidence contracts/testing.md#execution-ownership One pure in-process unit. No file is read.
 */
export function test_an_unreadable_manifest_costs_no_cache_key(): void {
  assert.deepEqual(
    [
      manifestVersion(() => ({ version: "1.2.3" })),
      manifestVersion(() => ({ name: "@ttsc/metro" })),
      manifestVersion(() => null),
      manifestVersion(() => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      }),
    ],
    ["1.2.3", "0", "0", "0"],
  );
}
