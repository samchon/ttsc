import assert from "node:assert/strict";

import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { createAliasingVolume } from "../../internal/createAliasingVolume";

/**
 * Verifies that the project tracker does not dismiss an event by a name that
 * the program cannot admit while the file has another name that it can.
 *
 * The tracker leaves its authority alone for an existing file without a source
 * extension and for everything below an excluded folder. A short name cuts the
 * extension off, and a volume that ignores case leads to a source folder by the
 * name of an excluded one. If the real path returns the asked name, neither
 * shows.
 *
 * 1. Open the tracker on a volume whose aliases are listed.
 * 2. Tell it a member by its short name, a source folder by the name
 *    `node_modules`, and a captured input there in another case.
 * 3. Assert that each withdraws the authority, also after its removal.
 * 4. Assert that a distinct file with each kind of name leaves it alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The real project tracker judges events that arrive through its watch operation under a real membership policy.
 * @evidence contracts/testing.md#independent-expectations The listed names say which spellings are one file. The excluded name and the extensions are those of the policy.
 * @evidence contracts/testing.md#distinguishing-cases A short file name, an aliased folder and an input in an excluded folder are separate rows, each beside a distinct object with the same event name.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a volume in memory. No native watcher or compiler starts.
 */
export async function test_project_tracker_withdraws_for_every_name_of_a_member(): Promise<void> {
  for (const [member, event, names, content] of [
    [
      "src/settings.json",
      "src/SETTIN~1.JSO",
      ["settings.json", "SETTIN~1.JSO"],
      false,
    ],
    [
      "Node_Modules/main.ts",
      "node_modules/main.ts",
      ["Node_Modules", "node_modules"],
      true,
    ],
    [
      "node_modules/lib/index.d.ts",
      "node_modules/lib/INDEX.D.TS",
      ["index.d.ts", "INDEX.D.TS"],
      true,
    ],
  ] as const)
    for (const state of ["aliased", "removed", "distinct"] as const) {
      const label = `${event} for ${member}, ${state}`;
      const volume = createAliasingVolume({
        ...(state === "distinct" ? {} : { aliases: [names] }),
        realpath: "asked",
      });
      const input = `/project/${member}`;
      volume.write("/project/tsconfig.json");
      volume.write(input);
      if (state === "distinct") volume.write(`/project/${event}`);
      const folder = input.slice(0, input.lastIndexOf("/"));
      const tracker = await createProjectMutationTracker(
        ["/project", folder]
          .filter((directory) => !directory.includes("/node_modules"))
          .map((directory) => ({
            path: directory,
            relevant: true,
            signature: directory,
          })),
        new Set([input]),
        volume.filesystem,
        PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
      );
      try {
        assert.equal(tracker.failed, false, label);
        assert.equal(tracker.unverified, undefined, label);
        if (state === "removed") volume.remove(input);
        volume.hear("change", event);
        assert.equal(
          tracker.unverified,
          state === "distinct" ? undefined : true,
          `authority after ${label}`,
        );
        assert.deepEqual(
          [...tracker.changes],
          content && state !== "distinct" ? [`/project/${event}`] : [],
          `changes after ${label}`,
        );
        assert.equal(tracker.membershipChanged, false, label);
      } finally {
        tracker.close();
      }
    }
}
