import assert from "node:assert/strict";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { planCompilerDirectoryWatchEvent } from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";

/**
 * Verifies a path created below a member-free output directory starts no
 * listing.
 *
 * The emit of a watch build writes declarations, whose `.ts` extension is a
 * member's, into new directories below `outDir`. The recursive Windows backend
 * reports them, and the planner listed the whole Program for each, although the
 * compiler excludes its output directories from its roots.
 *
 * 1. Plan a created output subdirectory holding a declaration, and a named
 *    declaration below it, on Windows and Linux: require no listing with the
 *    output directory supplied, and a listing without it.
 * 2. Plan a declaration created below an `outDir` that holds the sources, such as
 *    `.`: require the listing.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual directory-event planner for created directories and named declarations, checking its refresh decision.
 * @evidence contracts/testing.md#independent-expectations Literal booleans state the policy; supplied existence, directory classification and inspection describe the filesystem only.
 * @evidence contracts/testing.md#distinguishing-cases The same event with and without the output directory separates a listing from none, on a recursive and a per-directory backend, for a directory and for a file; an output directory holding a member keeps the listing.
 * @evidence contracts/testing.md#execution-ownership Executes the planner in one source-unit process with supplied virtual filesystem operations; no native watch, compiler or child process starts.
 */
export const test_compiler_directory_watch_event_planning_skips_member_free_outputs =
  (): void => {
    const root = path.resolve("watch-output-root");
    const source = path.join(root, "src", "main.ts");
    const output = path.join(root, "lib");
    const nested = path.join(output, "nested");
    const declaration = path.join(nested, "main.d.ts");
    const identities = createProjectInputPathIdentityContext({
      platform: process.platform,
      realpath: (location) => location,
      caseSensitive: () => undefined,
    });
    const plan = (
      platform: NodeJS.Platform,
      changed: string,
      outputs: string[] | undefined,
    ): boolean =>
      planCompilerDirectoryWatchEvent({
        changed,
        event: "rename",
        exists: () => true,
        identities,
        inspectDirectory: () => ({ directories: [], holds: true }),
        isDirectory: (location) => location === nested,
        location: platform === "win32" ? root : path.dirname(changed),
        ...(outputs === undefined ? {} : { outputs }),
        platform,
        trackedFiles: new Map([[source, source]]),
      }).refresh;

    // 1. A member-free output directory absorbs what its emit creates.
    for (const platform of ["win32", "linux"] as const)
      for (const changed of [nested, declaration]) {
        assert.equal(
          plan(platform, changed, [output]),
          false,
          `${platform}: ${changed} below the output directory lists nothing`,
        );
        assert.equal(
          plan(platform, changed, undefined),
          true,
          `${platform}: ${changed} lists without the output directory`,
        );
      }

    // 2. An outDir that holds the sources still lets a created file list.
    assert.equal(
      plan("win32", declaration, [root]),
      true,
      "an output directory holding a member keeps the listing",
    );
  };
