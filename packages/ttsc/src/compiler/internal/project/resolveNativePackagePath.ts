import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";

import { isFilesystemPathIdentityWithin } from "../../../internal/pathIdentity/isFilesystemPathIdentityWithin";
import { observeLexicalPackagePath } from "./observeLexicalPackagePath";
import { resolvePhysicalProjectPath } from "./resolvePhysicalProjectPath";
import { tellSkippedPackage } from "./tellSkippedPackage";

/**
 * Resolve with the caller's Node hooks, and refuse a known lossy POSIX result.
 * The observer reads the conditions after delegation from the same lookup. This
 * covers ordinary hooks that forward once. The lexical proof cannot replace a
 * different result or an error supplied by the caller.
 *
 * Node follows a found file by its text. What stands at the lossy name decides
 * whether it answers or throws an error of the file system for a package that
 * is there (samchon/ttsc#3837). It also remembers each step, so it can answer
 * with a file that is gone, or fail below the name that the system refuses
 * now.
 *
 * - An answer that stands belongs to another file, so it is refused.
 * - Without one the lookup fails as it did, and the caller goes on to its next
 *   place. One line tells which package was skipped, since it is there.
 *
 * @param notice Receives the line about a skipped package.
 * @evidence contracts/common.md#principled-implementation Preserves caller errors. The proof speaks about a caller result, or the path of a failed file system call behind it, only when that lies at or below the path that the text of the lexical selection leads to. It refuses a file that stands and tells a package that was skipped.
 * @evidence contracts/common.md#clear-and-simple-design Config inheritance and installed SDK selection share native alias handling without rebuilding Node package search.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A temporary hook delegates unchanged and observes the resulting condition context. That context does not reconstruct an arbitrary hook's provenance. The lossy old spelling is only compared and never opened by the witness.
 * @evidence contracts/common.md#meaningful-documentation States caller authority, observation scope and the refusal case.
 * @evidence contracts/portability.md#os-neutral-implementation Native Node resolution and filesystem APIs own package lookup and native alias qualification. Windows needs only the calling resolver.
 * @evidence contracts/performance.md#efficient-algorithms Performs one caller resolution and on POSIX one bounded lexical inspection, which a missing package does not need. The caller's standard resolver owns package traversal.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each resolution needs current observations. The worker owner handles startup reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The hook is deregistered after the caller lookup. This operation keeps no previous path or live worker handle.
 */
export function resolveNativePackagePath(
  resolver: NodeRequire,
  from: string,
  specifier: string,
  owner: "extended config" | "bundled Go executable",
  notice: (text: string) => void = (text) => void process.stderr.write(text),
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") return resolver.resolve(specifier);
  let conditions: string[] | undefined;
  let observing = false;
  const observer =
    typeof registerHooks === "function"
      ? registerHooks({
          resolve(request, context, next) {
            if (observing || request !== specifier)
              return next(request, context);
            observing = true;
            try {
              return next(request, context);
            } finally {
              conditions = [...context.conditions];
            }
          },
        })
      : undefined;
  let selected: string | undefined;
  let failure: FailedLookup | undefined;
  try {
    selected = resolver.resolve(specifier);
  } catch (error) {
    // The system refuses only the lookup of a found file. A package that is
    // missing has an error of Node itself.
    if (!isFailedLookup(error)) throw error;
    failure = error;
  } finally {
    observer?.deregister();
  }
  const lexical = observeLexicalPackagePath(from, specifier, conditions);
  if (lexical !== undefined && path.isAbsolute(lexical)) {
    try {
      resolvePhysicalProjectPath(lexical, owner);
    } catch (error) {
      // A different path or error of a registered hook is still authoritative.
      if (selected === lexical) throw error;
      const reached = selected ?? failure?.path;
      const followed = followText(lexical);
      if (
        reached !== undefined &&
        followed !== undefined &&
        isFilesystemPathIdentityWithin(followed.path, reached)
      ) {
        if (selected !== undefined && followed.error === undefined) throw error;
        tellSkippedPackage(specifier, from, lexical, notice);
        throw failure ?? followed.error;
      }
    }
  }
  if (selected === undefined) throw failure;
  return selected;
}

/** An error of the file system, which names the path it was asked for. */
type FailedLookup = NodeJS.ErrnoException & { path: string };

function isFailedLookup(error: unknown): error is FailedLookup {
  const { syscall, path: location } = (error ?? {}) as NodeJS.ErrnoException;
  return typeof syscall === "string" && typeof location === "string";
}

/**
 * Where the links of a path lead by their text, or the first path on that way
 * that the system refuses, with its error.
 */
function followText(
  location: string,
): { path: string; error?: FailedLookup } | undefined {
  try {
    return { path: fs.realpathSync(location) };
  } catch (error) {
    return isFailedLookup(error) ? { path: error.path, error } : undefined;
  }
}
