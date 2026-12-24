import fs from "node:fs";
import path from "node:path";

import { resolveBinary } from "./resolveBinary";

/**
 * Resolve the program that stands for the installed compiler during a watch, or
 * undefined when there is none and the compiler itself has to run.
 *
 * It is `ttsc-compile[.exe]` beside the helper that `resolveBinary` selects, so
 * both come from one installation. The helper cannot hold the compiler itself:
 * a watch keeps several helper processes, and each would keep the compiler's
 * tables in memory (samchon/ttsc#2902). A `TTSC_BINARY` that names a helper
 * alone has no such program beside it.
 *
 * @evidence contracts/common.md#principled-implementation The helper's own resolution decides the installation, and the published packages put both programs into one directory.
 * @evidence contracts/common.md#clear-and-simple-design One name beside one resolved path.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing program is reported as such; no other version or place stands in for it.
 * @evidence contracts/common.md#meaningful-documentation The prose states the place, the reason for a program of its own and when there is none.
 * @evidence contracts/portability.md#os-neutral-implementation The platform decides the executable suffix, and native path functions name the sibling.
 * @evidence contracts/performance.md#efficient-algorithms One existence check after the helper's resolution.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A watch keeps the process it starts, so the path is asked for once for each of them.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Resolution retains nothing.
 */
export function resolveCompileHost(
  opts: NonNullable<Parameters<typeof resolveBinary>[0]> = {},
): string | undefined {
  const helper = resolveBinary(opts);
  if (helper === null) return undefined;
  const suffix =
    (opts.platform ?? process.platform) === "win32" ? ".exe" : "";
  const host = path.join(path.dirname(helper), `ttsc-compile${suffix}`);
  return (opts.exists ?? fs.existsSync)(host) ? host : undefined;
}
