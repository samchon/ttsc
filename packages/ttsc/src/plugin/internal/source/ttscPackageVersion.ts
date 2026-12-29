import fs from "node:fs";
import path from "node:path";

import { ConfigJsonText } from "../../../internal/ConfigJsonText";

const DEFAULT_MANIFEST_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "package.json",
);

/**
 * The version of this ttsc package, read from its own manifest once per
 * process, or `"0.0.0"` when the manifest cannot be read or names no string
 * version. It selects published artifacts; a stored record names its writer by
 * `ttscBuildLabel`, which a patch moves.
 *
 * WARNING (#1726): a reader that only needs ttsc's own version must take it
 * here, never from `pluginBuildVersions`, which also resolves the project's
 * `typescript` package. A plugin descriptor evaluator opens a record store
 * while its module resolution recorder runs, and on a runtime whose
 * `require.resolve` consults resolve hooks every such lookup became an input of
 * the descriptor: absent `typescript` candidates below the cache root's
 * ancestors, whose proofs the system temporary directory's metadata then
 * withdrew. Reading a file here resolves no module.
 *
 * The host installation is assumed stable for the process lifetime; changing
 * its manifest does not refresh the label.
 *
 * @param manifestPath Optional manifest path override for unit verification;
 *   omitted callers share the process-memoized reading of this package's own
 *   `package.json`.
 * @evidence contracts/common.md#principled-implementation The label is this package's string manifest version, the same value plugin keys and record identities have always named; a missing, unreadable or non-string version yields the documented default instead of a guess.
 * @evidence contracts/common.md#clear-and-simple-design One reader owns the host version across both source-plugin builds and `ttsx` orphan lowering; `pluginBuildVersions` composes it with the project's compiler version.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The manifest beside the compiled module is read directly; no module resolution or fixture version stands in for it.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state the value, the regression that motivates a resolution-free reader and the process-stable premise.
 * @evidence contracts/portability.md#os-neutral-implementation The manifest path is joined with Node path APIs relative to this module, without separator or case assumptions.
 * @evidence contracts/performance.md#efficient-algorithms The first default call reads and parses one small manifest; later calls return the retained label.
 * @evidence contracts/performance.md#reuse-equivalent-work Every caller in the process shares one reading of an installation assumed stable for that process.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One label string is retained for the process lifetime; the synchronous read leaves no descriptor open.
 */
export function ttscPackageVersion(manifestPath?: string): string {
  if (manifestPath !== undefined) return readManifestVersion(manifestPath);
  if (version !== undefined) return version;
  version = readManifestVersion(DEFAULT_MANIFEST_PATH);
  return version;
}

function readManifestVersion(manifestPath: string): string {
  try {
    const manifest = ConfigJsonText.parse(
      fs.readFileSync(manifestPath, "utf8"),
    ) as { version?: unknown };
    return typeof manifest.version === "string" && manifest.version.length > 0
      ? manifest.version
      : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

let version: string | undefined;
