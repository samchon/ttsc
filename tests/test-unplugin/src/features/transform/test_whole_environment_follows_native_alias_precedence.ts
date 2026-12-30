import assert from "node:assert/strict";

import { compilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/compilerEnvironment";

/**
 * Verifies that each question about an environment reads the names a native
 * child receives, by the rule of the system it runs on.
 *
 * Windows keeps one of two names that differ only in case. A digest of both
 * compiles again for a value nobody reads, and one of the wrong name serves the
 * output of another value.
 *
 * 1. Keep insertion-order values and swap only the spelling of each key.
 * 2. Change only the losing alias and then change only insertion order.
 * 3. Name the scratch directory and a channel of the adapters in another case.
 * 4. Declare a compiler source under one, two, no and an empty name.
 *
 * @evidence contracts/testing.md#behavioral-verification Compares the actual digest, rows and declaration of supplied compiler environments.
 * @evidence contracts/testing.md#independent-expectations MODE wins on Windows. POSIX passes both names independently.
 * @evidence contracts/testing.md#distinguishing-cases A changed winner contrasts with a changed loser and unchanged entries in a new order. A name in another case is the same variable on one system and another one on the other.
 * @evidence contracts/testing.md#execution-ownership A synchronous unit uses plain supplied objects and starts no child. The platform is an argument, so every system judges both rules.
 */
export function test_whole_environment_follows_native_alias_precedence(): void {
  for (const platform of ["win32", "linux"] as const) {
    const windows = platform === "win32";
    const { selection, source, whole } = compilerEnvironment;
    const first = whole({ mode: "a", MODE: "b" }, platform);
    assert.notEqual(first, whole({ MODE: "a", mode: "b" }, platform));
    assert.equal(first, whole({ MODE: "b", mode: "a" }, platform));
    assert.equal(first === whole({ MODE: "b", mode: "" }, platform), windows);
    for (const name of ["Temp", "ttsc_unplugin_session", "ttsx_runtime_root"]) {
      const other = { MODE: "b", mode: "a", [name]: "x" };
      assert.equal(first === whole(other, platform), windows, name);
      assert.equal(
        whole({ MODE: "b", mode: "a", [name.toUpperCase()]: "x" }, platform),
        first,
        name.toUpperCase(),
      );
    }

    const declared = { ttsc_tsgo_source: "/lower" };
    assert.equal(source(declared, platform), windows ? "/lower" : undefined);
    assert.equal(
      source({ ...declared, TTSC_TSGO_SOURCE: "/upper" }, platform),
      "/upper",
    );
    assert.equal(source({ TTSC_TSGO_SOURCE: "" }, platform), undefined);
    assert.equal(source({}, platform), undefined);
    assert.deepEqual(
      selection(
        { ...declared, FORCE_COLOR: "1", ttsc_metro_options: "{}" },
        platform,
      ),
      windows ? [["ttsc_tsgo_source", "/lower"]] : [],
    );
  }
}
