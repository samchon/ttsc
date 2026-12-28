import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";

import { observeLexicalPackagePath } from "./observeLexicalPackagePath";
import { resolvePhysicalProjectPath } from "./resolvePhysicalProjectPath";

/**
 * Resolve with the caller's Node hooks, and refuse a known lossy POSIX result.
 * The observer reads the conditions after delegation from the same lookup. This
 * covers ordinary hooks that forward once. The lexical proof cannot replace a
 * different result or an error supplied by the caller.
 *
 * Node follows a found file by its text. Where no file has the lossy name, it
 * throws `ENOENT` for a package that is there (samchon/ttsc#3837). The proof
 * replaces that error when the same lookup of the lexical path fails alike.
 *
 * @evidence contracts/common.md#principled-implementation Preserves caller errors. A caller result, or an ENOENT of the lookup behind it, is refused only when an independent lexical resolution leads to the same lossy selection or failure.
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
): string {
  if (process.platform === "win32") return resolver.resolve(specifier);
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
  let failure: NodeJS.ErrnoException | undefined;
  try {
    selected = resolver.resolve(specifier);
  } catch (error) {
    // Only the lookup of a found file ends like this. A package that is missing
    // has a code of its own.
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT")
      throw error;
    failure = error as NodeJS.ErrnoException;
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
      let ordinary: string | undefined;
      let refused: NodeJS.ErrnoException | undefined;
      try {
        ordinary = fs.realpathSync(lexical);
      } catch (reason) {
        refused = reason as NodeJS.ErrnoException;
      }
      if (
        failure === undefined
          ? ordinary === selected
          : refused !== undefined &&
            refused.code === failure.code &&
            refused.path === failure.path
      )
        throw error;
    }
  }
  if (selected === undefined) throw failure;
  return selected;
}
