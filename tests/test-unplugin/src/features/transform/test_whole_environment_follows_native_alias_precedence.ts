import assert from "node:assert/strict";

import { compilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/compilerEnvironment";

/**
 * Verifies that the digest selects the names a native child receives.
 *
 * 1. Keep insertion-order values and swap only the spelling of each key.
 * 2. Change only the losing alias and then change only insertion order.
 *
 * @evidence contracts/testing.md#behavioral-verification Compares the actual cross-process digest of supplied compiler environments.
 * @evidence contracts/testing.md#independent-expectations MODE wins on Windows. POSIX passes both names independently.
 * @evidence contracts/testing.md#distinguishing-cases A changed winner contrasts with a changed loser and unchanged entries in a new order.
 * @evidence contracts/testing.md#execution-ownership A synchronous unit uses plain supplied objects and starts no child.
 */
export function test_whole_environment_follows_native_alias_precedence(): void {
  const first = compilerEnvironment.whole({ mode: "a", MODE: "b" });
  assert.notEqual(first, compilerEnvironment.whole({ MODE: "a", mode: "b" }));
  assert.equal(first, compilerEnvironment.whole({ MODE: "b", mode: "a" }));
  assert.equal(
    first === compilerEnvironment.whole({ MODE: "b", mode: "" }),
    process.platform === "win32",
  );
}
