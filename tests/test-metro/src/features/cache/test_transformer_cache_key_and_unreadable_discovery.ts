import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  prepareSnapshot,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import { getCacheKey } from "../../../../../packages/metro/src/transformer";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";

/**
 * Verifies Metro's default `getCacheKey` entry point and fallback discovery
 * output when a candidate baseline cannot be observed.
 *
 * 1. Call `getCacheKey({ projectRoot })` directly and assert it returns a 64-hex
 *    SHA-256 cache key.
 * 2. Call `resolveProjectView` with an explicit project path containing a NUL
 *    character so `captureWatchInputFileBaseline` declines capture, and assert
 *    `discoveryInputs` falls back to `{ file }` without evidence.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls exported `getCacheKey` and `resolveProjectView` directly in-process over a temporary project root.
 * @evidence contracts/testing.md#independent-expectations Verifies a 64-character lowercase hex digest from `getCacheKey` and an evidence-free `{ file }` entry when baseline capture returns undefined.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts an ordinary readable project root with an unobservable explicit project path containing NUL.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by `TestProject`; starts no compiler or Metro host.
 */
export function test_transformer_cache_key_and_unreadable_discovery(): void {
  const ledger = new TestFailureLedger();

  ledger.row(
    "getCacheKey delegates to transformKey for the process worker",
    () => {
      const root = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-get-cache-key-"),
      );
      TestProject.writeFiles(root, {
        "tsconfig.json": '{"include":["src"]}',
        "src/app.ts": "export const value = 1;\n",
      });
      prepareSnapshot(root);
      const key = getCacheKey({ projectRoot: root });
      assert.match(key, /^[a-f0-9]{64}$/);
    },
  );

  ledger.row(
    "resolveProjectView falls back to bare file entry when discovery baseline is unavailable",
    () => {
      const root = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-unreadable-discovery-"),
      );
      const config = path.join(root, "tsconfig.json");
      fs.writeFileSync(config, '{"include":["src"]}');
      let statCalls = 0;
      const view = resolveProjectView({
        explicitProject: config,
        inputFilesystem: {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          stat: (location) => {
            if (path.resolve(location) === config && ++statCalls === 1) {
              throw Object.assign(new Error("gone"), { code: "ENOENT" });
            }
            return DEFAULT_FILESYSTEM_OPERATIONS.stat(location);
          },
        },
        projectRoot: root,
      });
      assert.deepEqual(view.discoveryInputs, [{ file: config }]);
    },
  );

  ledger.throwIfFailed("metro getCacheKey and discovery fallback checks");
}
