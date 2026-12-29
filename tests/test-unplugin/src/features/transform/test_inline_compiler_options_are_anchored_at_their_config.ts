import assert from "node:assert/strict";
import path from "node:path";

import { normalizeCompilerOptionsForGeneratedTsconfig } from "../../../../../packages/unplugin/src/core/transform/tsconfig/normalizeCompilerOptionsForGeneratedTsconfig";

/**
 * Verifies inline compiler options keep the directory they were written for
 * when a generated config in another directory carries them.
 *
 * TypeScript resolves a relative option against the config that holds it, so an
 * option left relative would name a path below the scratch directory. A value
 * of the wrong type is the compiler's to report and has to arrive unchanged.
 *
 * 1. Normalize each path option, `paths` target and plugin entry with a spelling
 *    function that marks every path it receives.
 * 2. Assert the complete result, and that the caller's options did not change.
 *
 * @evidence contracts/testing.md#behavioral-verification The normalizer answers for authored options.
 * @evidence contracts/testing.md#independent-expectations TypeScript's anchoring of relative options defines the values, which path.join spells without the product.
 * @evidence contracts/testing.md#distinguishing-cases Strings and template paths are anchored, while numbers, booleans and entries of the wrong type stay as written.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over literal options. It reads no file and starts no compiler.
 */
export function test_inline_compiler_options_are_anchored_at_their_config(): void {
  const directory = path.resolve("project", "config");
  const elsewhere = path.resolve("elsewhere", "plugin.cjs");
  const spell = (file: string): string => `<${file}>`;
  const slash = (file: string): string => file.replace(/\\/g, "/");
  const options = {
    strict: true,
    baseUrl: "${configDir}/src",
    outDir: "../lib",
    outFile: 5,
    rootDirs: ["./a", 1],
    typeRoots: "./types",
    paths: { "#a/*": ["./a/*", 2], "#none": [3], "#text": "./text" },
    plugins: [
      "text",
      null,
      { transform: elsewhere, config: "./p.json", source: "package" },
    ],
  };
  const authored = structuredClone(options);
  assert.deepEqual(
    normalizeCompilerOptionsForGeneratedTsconfig(options, directory, spell),
    {
      strict: true,
      baseUrl: spell(path.join(directory, "src")),
      outDir: spell(path.join(path.dirname(directory), "lib")),
      outFile: 5,
      rootDirs: [spell(path.join(directory, "a")), 1],
      typeRoots: "./types",
      paths: { "#a/*": [spell(slash(path.join(directory, "a", "*")))] },
      plugins: [
        "text",
        null,
        {
          transform: spell(elsewhere),
          config: spell(path.join(directory, "p.json")),
          source: "package",
        },
      ],
    },
  );
  assert.deepEqual(options, authored, "the caller keeps its options");
}
