import path from "node:path";

import { packageBuildLabel } from "./packageBuildLabel";
import { ttscPackageVersion } from "./ttscPackageVersion";

/**
 * What names this running ttsc in every stored record, taken once per process:
 * its version, and for an edited installation also a digest of the edits
 * (`packageBuildLabel`). A package that cannot be read keeps the version alone,
 * and so does code that runs from its source beside a build: an edit of the
 * built files changes nothing in it.
 *
 * @returns The label.
 * @evidence contracts/common.md#principled-implementation The label comes from the package this module belongs to, by the one rule that also tells an edit.
 * @evidence contracts/common.md#clear-and-simple-design This owner only locates the package and keeps the answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No assumed version stands in for the package's own files.
 * @evidence contracts/common.md#meaningful-documentation The prose states the value and its fallback.
 * @evidence contracts/portability.md#os-neutral-implementation The package directory is joined with Node path APIs relative to this module.
 * @evidence contracts/performance.md#efficient-algorithms The first call costs one label; later calls return it.
 * @evidence contracts/performance.md#reuse-equivalent-work Every caller in the process shares one reading of an installation assumed stable for that process.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One string is kept for the process lifetime.
 */
export function ttscBuildLabel(): string {
  if (label !== undefined) return label;
  const code = path.resolve(__dirname, "..", "..", "..");
  try {
    // Code that runs from its source runs no built file, edited or not.
    label =
      path.basename(code) === "lib"
        ? packageBuildLabel(path.dirname(code))
        : ttscPackageVersion();
  } catch {
    label = ttscPackageVersion();
  }
  return label;
}

let label: string | undefined;
