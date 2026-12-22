import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { systemTempOutsideProject } from "./systemTempOutsideProject";

/**
 * Where `@ttsc/unplugin` and `@ttsc/metro` keep what they write for a project.
 *
 * The adapters write these places and `ttsc clean` removes them. The names live
 * here so that both sides use one definition.
 *
 * @evidence contracts/common.md#principled-implementation One definition of each place serves its writer and its cleaner, so neither can miss what the other names.
 * @evidence contracts/common.md#clear-and-simple-design The namespace only computes names; creation, qualification and removal stay with their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A name certifies neither existence nor ownership, and no caller is told otherwise.
 * @evidence contracts/common.md#meaningful-documentation The prose states who writes, who removes and why the names are shared.
 * @evidence contracts/portability.md#os-neutral-implementation Native joins, the native temporary selector and the available uid name every place.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each member documents its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers that repeat a question keep its answer.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export namespace unpluginState {
  /**
   * The directory that holds the records and signals of a build host's root.
   *
   * @evidence contracts/common.md#principled-implementation It lies below the root, where every host accepts a file dependency, and in the ignored cache of `node_modules`.
   * @evidence contracts/common.md#clear-and-simple-design One join.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A user's own folder is never named.
   * @evidence contracts/common.md#meaningful-documentation The summary states what the directory holds.
   * @evidence contracts/portability.md#os-neutral-implementation The native join keeps the root's spelling.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Short strings are joined.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Joining them again costs no more than keeping the name.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function hostDirectory(root: string): string {
    return path.join(root, "node_modules", ".cache", "ttsc", "unplugin");
  }

  /**
   * The name of this user's state directory below the temporary directory.
   *
   * @evidence contracts/common.md#principled-implementation The uid keeps the users of one shared temporary directory apart.
   * @evidence contracts/common.md#clear-and-simple-design One name with one optional suffix.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The name is no proof of ownership, which its users check.
   * @evidence contracts/common.md#meaningful-documentation The summary states whose directory it names.
   * @evidence contracts/portability.md#os-neutral-implementation A platform without user ids omits the suffix.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One short string is composed.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Composing it again costs no more than keeping it.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function userDirectoryName(): string {
    const user = process.getuid?.();
    return `ttsc-unplugin-sessions${user === undefined ? "" : `-${user}`}`;
  }

  /**
   * This user's state directory, outside the project.
   *
   * @throws When no temporary directory can be used.
   * @evidence contracts/common.md#principled-implementation The shared selector picks the temporary directory for every owner of private state.
   * @evidence contracts/common.md#clear-and-simple-design The selected parent joined with the user's name.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing temporary directory is reported, not replaced by a guess.
   * @evidence contracts/common.md#meaningful-documentation The summary and the failure are stated.
   * @evidence contracts/portability.md#os-neutral-implementation The selector returns the physical spelling that native watchers need.
   * @evidence contracts/performance.md#efficient-algorithms The delegated selector checks a few candidates and their ancestors.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A changed temporary directory asks for a new answer.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function userDirectory(projectRoot: string): string {
    return path.join(
      systemTempOutsideProject(projectRoot),
      userDirectoryName(),
    );
  }

  /**
   * The place below the user's state directory for the records of a host that
   * cannot write below its own root.
   *
   * @evidence contracts/common.md#principled-implementation The digest of the resolved root separates the hosts of one user.
   * @evidence contracts/common.md#clear-and-simple-design One digest below one fixed folder.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts 128 bits of the digest separate roots instead of a shortened path.
   * @evidence contracts/common.md#meaningful-documentation The summary states which hosts use it.
   * @evidence contracts/portability.md#os-neutral-implementation Hexadecimal names are valid in every filesystem.
   * @evidence contracts/performance.md#efficient-algorithms One digest of one path.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The host keeps the name it asked for.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function fallbackHostDirectory(
    userDirectory: string,
    root: string,
  ): string {
    return path.join(
      userDirectory,
      "hosts",
      digest(path.resolve(root)).slice(0, 32),
    );
  }

  /**
   * The folder below the user's state directory that keeps compiled projects for
   * every session of the user.
   *
   * @evidence contracts/common.md#principled-implementation It names no process, so a later session finds what an earlier one compiled.
   * @evidence contracts/common.md#clear-and-simple-design One constant.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The name claims no content; each reader proves what it adopts.
   * @evidence contracts/common.md#meaningful-documentation The summary states who shares the folder.
   * @evidence contracts/portability.md#os-neutral-implementation A plain lower-case name.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A constant computes nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant computes nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A constant retains nothing.
   */
  export const COMPILES = "shared";

  /**
   * What the name of every stored compile of a project begins with.
   *
   * The project is its physical root, so a link to it, or another case on a
   * filesystem that ignores case, names the same project.
   *
   * @evidence contracts/common.md#principled-implementation The physical root decides, because one project can be reached by several spellings.
   * @evidence contracts/common.md#clear-and-simple-design One digest of one path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Roots are digested whole, so one that begins with another's path stays a project of its own.
   * @evidence contracts/common.md#meaningful-documentation The prose states what makes two spellings one project.
   * @evidence contracts/portability.md#os-neutral-implementation The native realpath applies each filesystem's links and case; a root that is gone keeps its resolved spelling.
   * @evidence contracts/performance.md#efficient-algorithms One realpath and one digest.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A root can be linked elsewhere between two questions.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function compilePrefix(projectRoot: string): string {
    let physical = path.resolve(projectRoot);
    try {
      physical = fs.realpathSync.native(physical);
    } catch {
      // A root that no longer exists has no other spelling.
    }
    return digest(physical).slice(0, 16);
  }
}

function digest(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}
