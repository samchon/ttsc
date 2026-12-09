import assert from "node:assert/strict";

import { isCompilerRootFileName } from "../../../../../packages/ttsc/src/internal/compilerInput";

/**
 * Verifies the names the compiler's `include` expansion can select follow its
 * own extension sets.
 *
 * Callers that decide whether a file or a directory can hold compiler inputs
 * each spelled their own list of extensions, so their answers could differ from
 * the compiler's and from one another.
 *
 * 1. Ask about every TypeScript extension, declarations included, under every
 *    combination of the two options.
 * 2. Ask about every JavaScript extension and `.json`, with and without the option
 *    that enables them.
 * 3. Ask about other extensions, other letter cases and bare extensions.
 *
 * @evidence contracts/testing.md#behavioral-verification The exported predicate answers authored names through the public compiler-input entry.
 * @evidence contracts/testing.md#independent-expectations The expected sets are the pinned TypeScript-Go `SupportedTSExtensions`, `SupportedJSExtensions` and `.json`, written out literally.
 * @evidence contracts/testing.md#distinguishing-cases Each option enables only its own set; case variants, bare extensions and look-alike extensions are refused.
 * @evidence contracts/testing.md#execution-ownership A pure source unit with no filesystem, compiler or process.
 */
export function test_compiler_root_file_name_follows_the_compiler_extension_sets(): void {
  const combinations = [
    { allowJs: false, json: false },
    { allowJs: true, json: false },
    { allowJs: false, json: true },
    { allowJs: true, json: true },
  ];
  for (const options of combinations) {
    for (const name of [
      "a.ts",
      "a.tsx",
      "a.d.ts",
      "a.cts",
      "a.d.cts",
      "a.mts",
      "a.d.mts",
      "a.d.css.ts",
      "/project/src/index.ts",
      "C:\\project\\src\\index.tsx",
    ])
      assert.equal(isCompilerRootFileName(name, options), true, name);
    for (const name of ["a.js", "a.jsx", "a.cjs", "a.mjs"])
      assert.equal(
        isCompilerRootFileName(name, options),
        options.allowJs,
        `${name} ${JSON.stringify(options)}`,
      );
    assert.equal(
      isCompilerRootFileName("data.json", options),
      options.json,
      JSON.stringify(options),
    );
    for (const name of [
      "a.TS",
      "a.Tsx",
      "a.JS",
      "a.JSON",
      ".ts",
      ".js",
      ".json",
      "a.css",
      "a.vue",
      "a.ts.map",
      "a.tsbuildinfo",
      "a.d.ts.map",
      "ts",
    ])
      assert.equal(
        isCompilerRootFileName(name, options),
        false,
        `${name} ${JSON.stringify(options)}`,
      );
  }
}
