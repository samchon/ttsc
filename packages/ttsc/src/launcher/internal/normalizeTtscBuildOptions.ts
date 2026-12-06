import path from "node:path";

import type { parseTtscBuildArgs } from "./parseTtscBuildArgs";
import { resolveCacheDir } from "./resolveCacheDir";

/**
 * Anchor a build invocation's paths at its project directory.
 *
 * The `--cwd` option names the project directory, which may differ from the
 * directory the launcher was started in. A relative `--cache-dir` belongs to
 * that project, so it resolves against the resolved `--cwd`, never against the
 * launcher's own working directory.
 *
 * @evidence contracts/common.md#principled-implementation The project directory resolves first, and the cache option resolves against it through the shared CLI cache resolver.
 * @evidence contracts/common.md#clear-and-simple-design One function owns the invocation's directory anchoring; parsing and the cache precedence stay with their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No launcher directory, home path or guessed project root replaces the resolved `--cwd`.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state why the project directory, not the launcher's, anchors the cache option.
 * @evidence contracts/portability.md#os-neutral-implementation Node's native path resolution decides absolute and relative spellings on each host.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The normalized options return to the caller; nothing is retained.
 * @evidence contracts/performance.md#efficient-algorithms Two path resolutions over option text, with no filesystem access.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation normalizes its own options once.
 */
export function normalizeTtscBuildOptions(
  options: ReturnType<typeof parseTtscBuildArgs>,
): ReturnType<typeof parseTtscBuildArgs> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  return {
    ...options,
    cacheDir: resolveCacheDir(cwd, options.cacheDir),
    cwd,
  };
}
