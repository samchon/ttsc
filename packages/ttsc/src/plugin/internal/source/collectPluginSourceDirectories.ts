import fs from "node:fs";
import path from "node:path";

import { isMissingPathError } from "../../../system/path/isMissingPathError";
import { walkPluginSource } from "./walkPluginSource";

/**
 * The directories of one plugin source directory that an observer of the source
 * watches: the directory itself and every directory below it that the key of
 * the build reads (`walkPluginSource`). That leaves out a nested
 * `node_modules`, a repository's `.git`, ttsc's own `.ttsc`, and every folder
 * of ttsc's package root outside its Go module.
 *
 * These are candidate directories for nonrecursive observation. Native watcher
 * acquisition, event delivery and later topology changes belong to consumers;
 * this sequential listing does not prove every edit was observed. Names pruned
 * by policy are omitted regardless of who writes them. `ttsc --watch` and the
 * `ttscserver` selection-input capture share this enumeration rule. The root
 * uses stat (and may be an alias); listed child links are not descended into. A
 * non-directory root has no results, but a directory that disappears before it
 * is read stays in the returned list.
 *
 * @param root The plugin source directory.
 * @param readDirectory The directory reader for this observation.
 * @returns Absolute directories, `root` first.
 * @throws When a directory cannot be read for a reason other than having
 *   vanished while it was listed.
 * @evidence contracts/common.md#principled-implementation The walk that the key and the copy use visits the root and each folder of the source, giving nonrecursive watchers the directory population needed to observe source additions and edits.
 * @evidence contracts/common.md#clear-and-simple-design The shared walk and one vanished-entry classifier keep enumeration separate from watcher acquisition and callback ownership.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Directory selection delegates the actual source contract instead of hiding expensive or failing consumer directories behind local exceptions.
 * @evidence contracts/common.md#meaningful-documentation Native prose states root-first candidates, root-alias/vanishing-entry behavior and the separate consumer ownership of watcher acquisition, topology updates and event delivery.
 * @evidence contracts/portability.md#os-neutral-implementation Node's stat/Dirent/path APIs establish native directory kinds; only ENOENT/ENOTDIR mean a vanished entry, without OS-specific case assumptions.
 * @evidence contracts/performance.md#efficient-algorithms One traversal visits E listed entries, and its call depth is the depth of the folders. Processing includes root resolution/stat, native listings and name/path construction; the D returned paths retain their text, and the listings of the folders above the current one add peak space. This accounts for entry/path bytes as well as counts, without allocating watchers.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This lists current directories; the consumer owns sharing and replacing watcher populations.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The listing opens no lasting watcher or handle; its caller owns resources created from the returned paths.
 */
export function collectPluginSourceDirectories(
  root: string,
  readDirectory: typeof fs.readdirSync = fs.readdirSync,
): string[] {
  const directory = path.resolve(root);
  try {
    if (!fs.statSync(directory).isDirectory()) return [];
  } catch (error) {
    if (isMissingPathError(error)) return [];
    throw error;
  }
  const directories: string[] = [];
  walkPluginSource(directory, {
    list: (relative) => {
      const current = path.join(directory, relative);
      directories.push(current);
      try {
        return readDirectory(current, { withFileTypes: true }).map((entry) => ({
          entry,
          name: entry.name,
        }));
      } catch (error) {
        if (isMissingPathError(error)) return [];
        throw error;
      }
    },
  });
  return directories;
}
