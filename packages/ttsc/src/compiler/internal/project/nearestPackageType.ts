import fs from "node:fs";
import path from "node:path";

import { ConfigJsonText } from "../../../internal/ConfigJsonText";

/**
 * Nearest `package.json` `"type"` at or above `filename`, mirroring Node's
 * package-scope lookup: stops at the first readable manifest, defaulting
 * omitted or malformed `"type"` values (and root without a manifest) to
 * `"commonjs"`.
 *
 * Always reads current disk state (no cross-request memo) so watch reloads and
 * plugin descriptor evaluations observe live edits to `package.json`.
 *
 * @param filename File path whose enclosing package scope is queried.
 * @evidence contracts/common.md#principled-implementation Walks upward to the first readable `package.json` and stops there even on malformed JSON, matching Node's package-scope rule.
 * @evidence contracts/common.md#clear-and-simple-design Single stateless upward walk shared by `ttsc` and `@ttsc/lint`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never climbs past a malformed manifest to a farther ancestor and never caches across mutable watch cycles.
 * @evidence contracts/common.md#meaningful-documentation States stopping rule, CommonJS default and stateless freshness.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `path.resolve`/`path.dirname`/`path.join` and `ConfigJsonText.parse` across platforms.
 * @evidence contracts/performance.md#efficient-algorithms Performs one read attempt per ancestor directory until the first manifest is found.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers with immutable process lifetimes own any memoization.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state or handle after return.
 */
export function nearestPackageType(filename: string): "commonjs" | "module" {
  let dir = path.dirname(path.resolve(filename));
  for (;;) {
    let raw: string | undefined;
    try {
      raw = fs.readFileSync(path.join(dir, "package.json"), "utf8");
    } catch {
      raw = undefined;
    }
    if (raw !== undefined) {
      try {
        const manifest = ConfigJsonText.parse(raw);
        const type =
          typeof manifest === "object" && manifest !== null
            ? (manifest as { type?: unknown }).type
            : undefined;
        return type === "module" ? "module" : "commonjs";
      } catch {
        return "commonjs";
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return "commonjs";
    dir = parent;
  }
}
