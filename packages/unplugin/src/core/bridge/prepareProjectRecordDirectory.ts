import fs from "node:fs";
import path from "node:path";
import { nativeRealpath } from "ttsc/path-identity";

import { PROJECT_RECORD_DIRECTORY } from "./PROJECT_RECORD_DIRECTORY";
import { fallbackRecordStorage } from "./fallbackRecordStorage";
import { hostToolDirectory } from "./hostToolDirectory";

/**
 * Create the record directory under the current physical installation.
 * Automatic cache components are checked one at a time before descending into
 * them. Explicit record owners and the same-volume fallback supply an already
 * selected parent. The result is the spelling the publisher writes through.
 *
 * @evidence contracts/common.md#principled-implementation Native realpath and lstat keep every automatic cache component under an ordinary physical node_modules installation before the record writer accesses it.
 * @evidence contracts/common.md#clear-and-simple-design One owner handles the default cache policy for both directory preparation and record publication.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An alias at a default cache child refuses writes before recursion can reach its destination.
 * @evidence contracts/common.md#meaningful-documentation The prose explains physical placement, explicit ownership and the returned address.
 * @evidence contracts/portability.md#os-neutral-implementation Native fs and path primitives check directory kinds and preserve the root volume, a mapped network drive and native spelling.
 * @evidence contracts/performance.md#efficient-algorithms The default layout performs a bounded sequence of direct child checks. Explicit paths retain their recursive parent creation cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each preparation observes current filesystem topology.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Created directories belong to the persistent record protocol. No additional scratch or open handle survives preparation.
 */
export function prepareProjectRecordDirectory(
  directory: string,
  privateStorage = false,
): string {
  if (privateStorage) {
    if (fallbackRecordStorage(directory, true) === true) return directory;
    throw new Error(
      `@ttsc/unplugin: unsafe private project record directory: ${directory}`,
    );
  }
  const tool = path.dirname(directory);
  const workspace = path.resolve(tool, "../../../..");
  if (
    path.basename(directory) !== PROJECT_RECORD_DIRECTORY ||
    path.resolve(tool) !== hostToolDirectory(workspace)
  ) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    return directory;
  }
  return installationRecords(workspace, true);
}

/**
 * Probe the default record layout without creating it (samchon/ttsc#1942).
 *
 * @evidence contracts/common.md#principled-implementation The probe walks the components creation walks, with the same physical-installation and ordinary-directory checks, and asks the OS for the access creation needs.
 * @evidence contracts/common.md#clear-and-simple-design Probing and creation share one walk, so the two cannot disagree on the layout.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is created, and a link or file at a component refuses the location instead of being followed.
 * @evidence contracts/common.md#meaningful-documentation The member comment states what qualifies and which caller decides on it.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath, lstat and access report links, kinds and permissions on every platform.
 * @evidence contracts/performance.md#efficient-algorithms At most two realpath calls, six lstat calls and one access check.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The installation can change between configuration passes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Probing creates and retains nothing.
 */
export namespace prepareProjectRecordDirectory {
  /**
   * Whether the default record directory below a host root can hold records,
   * observed without creating anything: every present component passes the
   * checks creation applies, and the first missing one has a parent the current
   * user can create in and traverse. A host with no per-module cache control
   * decides on this before any record is written
   * (`farmPersistentCacheWithoutRecords`).
   *
   * @param root The build host's effective filesystem root.
   */
  export function available(root: string): boolean {
    try {
      installationRecords(root, false);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Walk `node_modules/.cache/ttsc/unplugin/records` below a host root's physical
 * installation, creating each missing component, or, without `create`, stopping
 * at the first missing one once its parent admits creation. Returns the
 * physical record directory, or the directory a probe stopped at. Throws when a
 * component is unsafe or inaccessible.
 */
function installationRecords(workspace: string, create: boolean): string {
  const root = nativeRealpath(workspace);
  const lexicalModules = path.join(root, "node_modules");
  if (fs.lstatSync(lexicalModules, { throwIfNoEntry: false }) === undefined) {
    if (!create) {
      fs.accessSync(root, fs.constants.W_OK | fs.constants.X_OK);
      return root;
    }
    try {
      fs.mkdirSync(lexicalModules);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  let physical = nativeRealpath(lexicalModules);
  if (
    path.basename(physical) !== "node_modules" ||
    !fs.lstatSync(physical).isDirectory()
  )
    throw new Error(
      `@ttsc/unplugin: unsafe record installation: ${lexicalModules}`,
    );
  for (const name of [".cache", "ttsc", "unplugin", PROJECT_RECORD_DIRECTORY]) {
    const parent = physical;
    physical = path.join(physical, name);
    let entry = fs.lstatSync(physical, { throwIfNoEntry: false });
    if (entry === undefined) {
      if (!create) {
        fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
        return parent;
      }
      try {
        fs.mkdirSync(physical);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      entry = fs.lstatSync(physical);
    }
    if (!entry.isDirectory())
      throw new Error(
        `@ttsc/unplugin: unsafe project record directory: ${physical}`,
      );
  }
  if (!create)
    fs.accessSync(
      physical,
      fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK,
    );
  return physical;
}
