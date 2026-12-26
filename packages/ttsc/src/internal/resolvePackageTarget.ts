import { fileURLToPath, pathToFileURL } from "node:url";

import { isPathWithin } from "../plugin/internal/source/isPathWithin";

/**
 * Apply Node's `PACKAGE_TARGET_RESOLVE` to one `exports` target.
 * A specific request substitutes its pattern first. A prebuild hint
 * can retain the pattern to inspect its extension.
 *
 * A string must be a `./` URL target whose segments name no `.`, `..`, or
 * `node_modules`, and must stay inside the package after URL resolution and
 * native filename decoding. Anything else is an invalid target. An object
 * tries its keys in package order and returns the first branch that matches,
 * so a matched `null` ends the search instead of falling through to
 * `default`. An array returns its first matching entry, passing over entries
 * that are invalid or `null`, and ends with the last of those outcomes.
 * Neither a selected path nor a missing file triggers another alternative.
 *
 * @param target The selected package export branch, before URL decoding.
 * @param conditions Active names, including the always available default.
 * @param packageDir Absolute directory containing the manifest.
 * @param packageJson Absolute manifest path anchoring the URL.
 * @returns The absolute path, null for a block or undefined for no match.
 * @throws An invalid target or condition map, or a URL decoding error.
 * @evidence contracts/common.md#principled-implementation Node's PACKAGE_TARGET_RESOLVE gives arrays a fallback after a blocked or invalid entry. A matched block stops an object. A valid URL ends the search before any file lookup.
 * @evidence contracts/common.md#clear-and-simple-design Plugin requests and cold workspace discovery supply their own conditions. Only their callers decide how to handle errors and missing files.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No specific package, condition or file extension receives a different target rule.
 * @evidence contracts/common.md#meaningful-documentation The return states distinguish a blocked request from a missing condition. The opening explains what each caller does with patterns.
 * @evidence contracts/portability.md#os-neutral-implementation Node converts the native manifest path to a URL and decodes the target back to a native file. Containment is lexical.
 * @evidence contracts/performance.md#efficient-algorithms Object keys are checked once before selecting a branch. Each considered entry is visited at most once per call. URL and containment work scales with path lengths.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers select the branch and active condition set. No answers are shared across changes to either.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Stack depth follows nesting. Only active entry lists and the last rejected alternative per array are needed. No handles are acquired.
 */
export function resolvePackageTarget(
  target: unknown,
  conditions: ReadonlySet<string>,
  packageDir: string,
  packageJson: string,
): string | null | undefined {
  if (typeof target === "string") {
    if (
      !target.startsWith("./") ||
      INVALID_TARGET_SEGMENT.test(target.slice(2))
    ) {
      throw invalidPackageTarget(target, packageJson);
    }
    const file = fileURLToPath(new URL(target, pathToFileURL(packageJson)));
    if (!isPathWithin(file, packageDir)) {
      throw invalidPackageTarget(target, packageJson);
    }
    return file;
  }
  if (Array.isArray(target)) {
    if (target.length === 0) return null;
    let last: { error: unknown } | null | undefined;
    for (const entry of target) {
      let resolved: string | null | undefined;
      try {
        resolved = resolvePackageTarget(
          entry,
          conditions,
          packageDir,
          packageJson,
        );
      } catch (error) {
        if (!isInvalidPackageTarget(error)) throw error;
        last = { error };
        continue;
      }
      if (resolved === undefined) continue;
      if (resolved === null) {
        last = null;
        continue;
      }
      return resolved;
    }
    if (last === undefined || last === null) return last;
    throw last.error;
  }
  if (target === null) return null;
  if (typeof target === "object") {
    const entries = Object.entries(target as Record<string, unknown>);
    if (
      entries.some(([key]) => {
        const numeric = Number(key);
        return String(numeric) === key && numeric >= 0 && numeric < 0xffffffff;
      })
    ) {
      throw Object.assign(
        new Error(
          `ttsc: "exports" in ${packageJson} cannot contain numeric condition keys`,
        ),
        { code: "ERR_INVALID_PACKAGE_CONFIG" },
      );
    }
    for (const [key, value] of entries) {
      if (!conditions.has(key)) continue;
      const resolved = resolvePackageTarget(
        value,
        conditions,
        packageDir,
        packageJson,
      );
      if (resolved !== undefined) return resolved;
    }
    return undefined;
  }
  throw invalidPackageTarget(String(target), packageJson);
}

/**
 * A path segment an `exports` target may not name: `.`, `..`, or
 * `node_modules`, each also percent-encoded, as Node's resolver rejects
 * them.
 */
const INVALID_TARGET_SEGMENT =
  /(^|\\|\/)((\.|%2e)(\.|%2e)?|(n|%6e|%4e)(o|%6f|%4f)(d|%64|%44)(e|%65|%45)(_|%5f)(m|%6d|%4d)(o|%6f|%4f)(d|%64|%44)(u|%75|%55)(l|%6c|%4c)(e|%65|%45)(s|%73|%53))(\\|\/|$)/i;

function invalidPackageTarget(target: string, packageJson: string): Error {
  return Object.assign(
    new Error(
      `ttsc: invalid "exports" target ${JSON.stringify(target)} for plugin resolution in ${packageJson}`,
    ),
    { code: "ERR_INVALID_PACKAGE_TARGET" },
  );
}

function isInvalidPackageTarget(error: unknown): boolean {
  return (
    (error as { code?: unknown } | null)?.code === "ERR_INVALID_PACKAGE_TARGET"
  );
}
