import path from "node:path";

import { packageBuildLabel } from "./packageBuildLabel";
import { ttscPackageVersion } from "./ttscPackageVersion";

/**
 * What names this running ttsc in every stored record, taken once per process:
 * its version, and for a patched installation also a digest of its code
 * (`packageBuildLabel`). A package that cannot be read keeps the version alone.
 *
 * WARNING (#1726): like `ttscPackageVersion`, this resolves no module.
 *
 * @returns The label.
 * @evidence contracts/common.md#principled-implementation The label comes from the package this module belongs to, by the one rule that also tells a patch.
 * @evidence contracts/common.md#clear-and-simple-design This owner only locates the package and keeps the answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No module resolution and no assumed version stand in for the package's own files.
 * @evidence contracts/common.md#meaningful-documentation The prose states the value, its fallback and the resolution-free rule.
 * @evidence contracts/portability.md#os-neutral-implementation The package directory is joined with Node path APIs relative to this module.
 * @evidence contracts/performance.md#efficient-algorithms The first call costs one label; later calls return it.
 * @evidence contracts/performance.md#reuse-equivalent-work Every caller in the process shares one reading of an installation assumed stable for that process.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One string is kept for the process lifetime.
 */
export function ttscBuildLabel(): string {
  if (label !== undefined) return label;
  try {
    label = packageBuildLabel(path.resolve(__dirname, "..", "..", "..", ".."));
  } catch {
    label = ttscPackageVersion();
  }
  return label;
}

let label: string | undefined;
