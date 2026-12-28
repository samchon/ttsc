import assert from "node:assert/strict";
import path from "node:path";

import { literalGlobRoot } from "../../../../../packages/ttsc/src/launcher/internal/watch/literalGlobRoot";

/**
 * Verifies a glob is watched from the deepest directory every match lies below.
 *
 * A root that is too deep misses matches, and one that is too high has a whole
 * volume heard.
 *
 * 1. Ask for patterns whose first wildcard stands in a file name, in a directory
 *    name or nowhere.
 * 2. Ask for one that begins at the root of the volume, and for a relative one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function answers for each pattern.
 * @evidence contracts/testing.md#independent-expectations Each expected directory is written beside its pattern.
 * @evidence contracts/testing.md#distinguishing-cases A wildcard inside a directory name stands beside one that begins a name, `?` beside `*`, and the volume root beside a directory in it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over spellings; it reads no file and starts no process.
 */
export function test_the_literal_root_of_a_glob_is_its_deepest_certain_directory(): void {
  const volume = path.parse(process.cwd()).root;
  const at = (...parts: string[]): string => path.join(volume, ...parts);
  for (const [pattern, expected] of [
    // 1.
    [at("project", "api", "**", "*.json"), at("project", "api")],
    [at("project", "api", "v?.json"), at("project", "api")],
    [at("project", "api*", "deep", "one.json"), at("project")],
    [at("project", "api", "one.json"), at("project", "api")],
    // 2.
    [at("*.json"), volume],
    [at("**", "*.json"), volume],
    [at("project", "*.json"), at("project")],
    [path.join("api", "*.json"), path.resolve("api")],
  ] as const)
    assert.equal(literalGlobRoot(pattern), expected, pattern);
}
