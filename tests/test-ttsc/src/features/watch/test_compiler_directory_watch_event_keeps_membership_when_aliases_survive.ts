import assert from "node:assert/strict";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { CompilerTrackedFilesIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/CompilerTrackedFilesIndex";
import { planCompilerDirectoryWatchEvent } from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";

/**
 * Verifies a possible alias cannot hide a membership change (#3112).
 *
 * 1. Add a name beside a possible alias. Keep the surviving candidate and check
 *    which backend events can also carry a new file.
 * 2. Delete an exact member or replace it with a directory. Require a listing even
 *    though the possible alias survives.
 * 3. Edit the exact member in place. Only that file needs a content check.
 * 4. Name a known output beside the alias. No listing is needed.
 *
 * @evidence contracts/testing.md#behavioral-verification The planner returns content candidates and the membership decision for each authored event.
 * @evidence contracts/testing.md#independent-expectations The fixture supplies the old population and current file kinds. Renames can add files on every backend and a macOS change can also announce a copy.
 * @evidence contracts/testing.md#distinguishing-cases A surviving possible alias competes with additions, deletions, directory replacements and exact edits under indexed and unindexed lookup.
 * @evidence contracts/testing.md#execution-ownership Only in-memory maps and injected filesystem answers participate.
 */
export function test_compiler_directory_watch_event_keeps_membership_when_aliases_survive(): void {
  const location = "/work/src";
  const changed = location + "/other.ts";
  for (const sibling of [location + "/café.ts", location + "/OTHER.ts"]) {
    const identities = createProjectInputPathIdentityContext({
      caseSensitive: () => undefined,
      platform: "linux",
      realpath: (file) => file,
    });
    for (const platform of ["linux", "win32", "darwin"] as const) {
      for (const indexed of [false, true]) {
        const plan = (
          state: "new" | "missing" | "directory" | "file" | "output",
          event: string,
        ) => {
          const trackedFiles = new Map([[sibling, sibling]]);
          if (state !== "new" && state !== "output")
            trackedFiles.set(changed, changed);
          const probed = new Set<string>();
          const result = planCompilerDirectoryWatchEvent({
            changed,
            event,
            exists: (file) => {
              assert.equal(indexed, false, "repeated the file kind probe");
              return file === sibling || state !== "missing";
            },
            identities,
            isDirectory: (file) => file === changed && state === "directory",
            isFile: indexed
              ? (file) => {
                  assert.ok(!probed.has(file), "probed a candidate twice");
                  probed.add(file);
                  return file === sibling || state === "file";
                }
              : undefined,
            location,
            outputFiles:
              state === "output" ? new Map([[changed, changed]]) : undefined,
            platform,
            trackedFiles,
            trackedIndex: indexed
              ? CompilerTrackedFilesIndex.create(trackedFiles, "linux")
              : undefined,
          });
          if (indexed && state === "file")
            assert.deepEqual([...probed], [changed]);
          return result;
        };
        assert.deepEqual(
          plan("new", "rename"),
          { changes: [sibling], refresh: true },
          "possible alias hid a new member",
        );
        assert.deepEqual(plan("new", "change"), {
          changes: [sibling],
          refresh: platform === "darwin",
        });
        for (const state of ["missing", "directory"] as const)
          assert.deepEqual(plan(state, "rename"), {
            changes: [sibling],
            refresh: true,
          });
        assert.deepEqual(plan("file", "rename"), {
          changes: [changed],
          refresh: false,
        });
        assert.deepEqual(plan("output", "rename"), {
          changes: [sibling],
          refresh: false,
        });
      }
    }
  }
}
