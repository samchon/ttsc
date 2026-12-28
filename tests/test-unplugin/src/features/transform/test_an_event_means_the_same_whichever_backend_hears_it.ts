import assert from "node:assert/strict";
import path from "node:path";

import { ClockProbe } from "../../../../../packages/unplugin/src/core/transform/clock/ClockProbe";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { registerBrokeredMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/registerBrokeredMutationTracker";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

type Hear = (
  directory: string,
  filename: string | null,
  eventType: string,
) => void;

/** What a tracker holds after one event. */
interface Witness {
  changes: string[];
  membership: boolean;
}

/**
 * Verifies an event leaves the same witness in a tracker whether the isolated
 * watch process or a watch of this process reports it.
 *
 * The meaning was written once for each way. A replaced file that only the
 * content rule admits was no change through the process, and the adapter's own
 * clock probe was a change of an input without it (samchon/ttsc#3950).
 *
 * 1. Open a project tracker and an input tracker over each backend.
 * 2. Report every event of one table through the backend that the tracker has.
 * 3. Assert the recorded paths and the kind of each witness.
 *
 * @evidence contracts/testing.md#behavioral-verification Both constructors run whole over real files, the registration with the broker included. Only the native watch and the opening of the broker are supplied.
 * @evidence contracts/testing.md#independent-expectations Each expected witness is written in the table from what the event does to the program that the unit made, and both backends are held to it.
 * @evidence contracts/testing.md#distinguishing-cases An edit against a replacement, a root file against an imported file outside the include, a new file, an event without a name, and a probe of the clock against a package file beside it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The backend is an argument, so every system runs both, and no process or native watch starts.
 */
export async function test_an_event_means_the_same_whichever_backend_hears_it(): Promise<void> {
  const ledger = new TestFailureLedger();
  const probe = [
    "node_modules",
    ".cache",
    "ttsc",
    "temp",
    `${ClockProbe.DIRECTORY_PREFIX}12-ab`,
    ClockProbe.FILE,
  ].join("/");
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "lib/imported.ts": "export {};\n",
      "node_modules/pkg/index.d.ts": "",
      [probe]: "",
      "src/main.ts": "export {};\n",
      "src/new.ts": "",
    }),
  );
  const at = (name: string): string => path.join(root, name);
  const nothing: Witness = { changes: [], membership: false };
  const change = (name: string): Witness => ({
    changes: [at(name)],
    membership: false,
  });
  const mutation = (name: string): Witness => ({
    changes: [at(name)],
    membership: true,
  });

  for (const backend of ["this process", "the watch process"]) {
    const heard: Hear[] = [];
    const filesystem: TtscTransformFilesystemOperations = {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      caseSensitive: () => true,
      watch: (watched, listener) => {
        heard.push((directory, filename, eventType) => {
          if (directory === watched) listener(eventType, filename);
        });
        return { close: () => undefined };
      },
    };
    const register: typeof registerBrokeredMutationTracker | undefined =
      backend === "this process"
        ? undefined
        : (tracker, locations, allEvents, view, options) =>
            registerBrokeredMutationTracker(
              tracker,
              locations,
              allEvents,
              view,
              {
                ...options,
                open: (_locations, { sink }) => {
                  heard.push(sink.event);
                  return {
                    close: () => undefined,
                    drain: async () => true,
                    ready: Promise.resolve(),
                  };
                },
              },
            );
    /** Report each event to the tracker, and compare the witness it leaves. */
    const judge = (
      name: string,
      tracker: TtscProjectMutationTracker,
      rows: readonly [string, string | null, Witness][],
    ): void => {
      ledger.row(`${name} over ${backend}: opened`, () => {
        assert.equal(tracker.failed, false);
        assert.equal(heard.length, 1);
      });
      for (const [eventType, filename, expected] of rows)
        ledger.row(`${name} over ${backend}: ${eventType} ${filename}`, () => {
          tracker.changes.clear();
          tracker.membershipChanged = false;
          for (const hear of heard) hear(root, filename, eventType);
          assert.deepEqual(
            {
              changes: [...tracker.changes],
              membership: tracker.membershipChanged,
            },
            expected,
          );
        });
      tracker.close();
      heard.length = 0;
    };

    judge(
      "a project tracker",
      await createProjectMutationTracker(
        [root, at("lib"), at("src")].map((directory) => ({
          path: directory,
          relevant: true,
          signature: "",
        })),
        new Set([at("lib/imported.ts"), at("src/main.ts")]),
        filesystem,
        {
          ...PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
          rootFileSpecs: { files: [], include: [`${at("src")}/**/*`] },
          useCaseSensitiveFileNames: true,
        },
        register,
      ),
      [
        ["change", "src/main.ts", change("src/main.ts")],
        ["rename", "src/main.ts", mutation("src/main.ts")],
        ["change", "src/new.ts", mutation("src/new.ts")],
        ["change", "lib/imported.ts", change("lib/imported.ts")],
        ["rename", "lib/imported.ts", change("lib/imported.ts")],
        ["rename", "node_modules/pkg/index.d.ts", nothing],
        ["rename", probe, nothing],
        ["rename", null, mutation("")],
      ],
    );
    judge(
      "an input tracker",
      await createHostInputMutationTracker(
        [at("node_modules")],
        filesystem,
        new Set([at("node_modules")]),
        "all",
        root,
        new Map([[at("node_modules"), "subtree" as const]]),
        undefined,
        register,
      ),
      [
        [
          "change",
          "node_modules/pkg/index.d.ts",
          change("node_modules/pkg/index.d.ts"),
        ],
        [
          "rename",
          "node_modules/pkg/index.d.ts",
          mutation("node_modules/pkg/index.d.ts"),
        ],
        ["change", probe, nothing],
        ["rename", probe, nothing],
        ["rename", null, mutation("")],
      ],
    );
  }
  ledger.throwIfFailed("an event meant something else by its backend");
}
