import crypto from "node:crypto";
import fs from "node:fs";

import { PnpmWorkspace } from "../../../internal/PnpmWorkspace";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { isMissingPathError } from "../../../system/path/isMissingPathError";

/**
 * Take one workspace input observation of the same kind as `expected`.
 *
 * Nothing stands at a path below a regular file, for which POSIX says `ENOTDIR`
 * and Windows `ENOENT`. Both are `missing`, as the recorders of the inputs
 * spell them. A directory listing whose path holds no directory answers the
 * kind of that path, and so does a digest whose path holds one.
 *
 * @evidence contracts/common.md#principled-implementation Each kind is re-taken by the operation the native host used for it.
 * @evidence contracts/common.md#clear-and-simple-design The change test and the launcher's own publications share this observer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the two errors that prove absence answer missing. Missing and unreadable inputs stay distinct observations rather than equal successes.
 * @evidence contracts/common.md#meaningful-documentation The prose names the kind selection.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath, stat and file reads keep platform identity, and the errors of both systems for an absent path agree.
 * @evidence contracts/performance.md#efficient-algorithms Directory witnesses sort immediate names in UTF-8 order. Other inputs require one native query or one file read, and a path of the other kind one query more.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current filesystem.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns one string and retains nothing.
 */
export function observeWorkspaceInput(file: string, expected: string): string {
  try {
    if (expected.startsWith("entries:"))
      return PnpmWorkspace.packageDirectoryObservation(file);
    if (expected.startsWith("realpath:"))
      return "realpath:" + nativeRealpath(file);
    if (expected.startsWith("sha256:"))
      return (
        "sha256:" +
        crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
      );
    const stat = fs.statSync(file);
    return stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "other";
  } catch (error) {
    if (!isMissingPathError(error))
      return expected.startsWith("sha256:") &&
        observeWorkspaceInput(file, "") === "directory"
        ? "directory"
        : "unavailable";
    return expected.startsWith("entries:")
      ? observeWorkspaceInput(file, "")
      : "missing";
  }
}
