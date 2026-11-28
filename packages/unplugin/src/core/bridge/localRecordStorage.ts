import fs from "node:fs";
import path from "node:path";

import { PROJECT_RECORD_DIRECTORY } from "./PROJECT_RECORD_DIRECTORY";

/**
 * Qualify `<root>/.ttsc/records`, ttsc's own project-local record directory,
 * without following a link at `.ttsc` or `records` (samchon/ttsc#1942). Project
 * discovery skips `.ttsc` and `ttsc clean` removes it. A present component must
 * be an ordinary directory; a missing one needs a writable parent, and creation
 * mode acquires it after creating the root itself as an explicit record owner's
 * parent always was. A `.ttsc` this call creates ignores itself in git, so
 * machine-local records are never committed; an existing one is left as it is.
 * Any other directory is not this location.
 *
 * @param directory The candidate `<root>/.ttsc/records`.
 * @param create Whether to create the missing components.
 * @evidence contracts/common.md#principled-implementation Each component is observed with lstat before it is used, so a link or file at `.ttsc` or `records` refuses the location instead of redirecting records.
 * @evidence contracts/common.md#clear-and-simple-design Probing and creation share one component walk, as the private fallback's qualification does.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the fixed `.ttsc/records` layout qualifies; no other project directory becomes record storage.
 * @evidence contracts/common.md#meaningful-documentation The comment names the layout, why it is project-local yet ttsc-owned, and the refusal rule.
 * @evidence contracts/portability.md#os-neutral-implementation Node's lstat reports a Windows junction and a POSIX symbolic link as links, never as directories.
 * @evidence contracts/performance.md#efficient-algorithms At most two lstat calls, two mkdir calls, one ignore-file create and one access check.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The directory can change between deliveries, so each call observes it.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Created directories persist as the record store; no handle is retained.
 */
export function localRecordStorage(
  directory: string,
  create: boolean,
): boolean {
  const tool = path.dirname(directory);
  if (
    path.basename(directory) !== PROJECT_RECORD_DIRECTORY ||
    path.basename(tool) !== ".ttsc"
  )
    return false;
  try {
    let prior = path.dirname(tool);
    // The root itself is the caller's, so creation keeps the recursive parent
    // creation an explicit record owner always had.
    if (create) fs.mkdirSync(prior, { recursive: true });
    for (const component of [tool, directory]) {
      let stat = fs.lstatSync(component, { throwIfNoEntry: false });
      if (stat === undefined) {
        if (!create) {
          fs.accessSync(prior, fs.constants.W_OK | fs.constants.X_OK);
          return true;
        }
        let created = true;
        try {
          fs.mkdirSync(component);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          created = false;
        }
        stat = fs.lstatSync(component);
        if (created && component === tool && stat.isDirectory())
          try {
            fs.writeFileSync(path.join(tool, ".gitignore"), "*\n", {
              flag: "wx",
            });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          }
      }
      if (!stat.isDirectory()) return false;
      prior = component;
    }
    fs.accessSync(
      prior,
      fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}
