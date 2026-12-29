import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTrackedInputScope } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscTrackedInputScope";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the host-input tracker records exactly the events that can change
 * what the compiler observed about each input (samchon/ttsc#1384).
 *
 * TypeScript-Go probes `DirectoryExists(<root>/node_modules)` for every package
 * resolution, and every event below a recorded directory used to count against
 * it, so `vitest` writing its cache there sent every later delivery to probe
 * its whole input set. In the other direction, replacing an ancestor directory
 * reports only that directory, and an ancestor that was not itself an input
 * went unheard while silence stood as proof.
 *
 * 1. Track a presence-only directory, a listed directory, a read file, and a
 *    missing candidate, outside a project and inside one.
 * 2. Deliver each row's event and assert the witness it records, if any.
 * 3. Deliver an event without a name, which every tracker counts as a mutation
 *    (samchon/ttsc#1424).
 *
 * @evidence contracts/testing.md#behavioral-verification createHostInputMutationTracker opens through a supplied watch, and its listeners are called by the test.
 * @evidence contracts/testing.md#independent-expectations The rows follow from what the compiler asked about each input: whether it exists, what it lists, or what it holds.
 * @evidence contracts/testing.md#distinguishing-cases Inputs outside and inside the project, a content change against a rename, a tracker of renames against one of all events, and an event without a name.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary tree. The brokered path calls the same classifier; no native watch runs.
 */
export async function test_host_input_tracker_relevance_follows_observed_scopes(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unplugin-tracker-scopes-"),
  );
  TestProject.writeFiles(root, {
    "external/lib/types.d.ts": "export {};\n",
    "external/node_modules/pkg/index.d.ts": "export {};\n",
    "external/types/existing/index.d.ts": "export {};\n",
    "project/lib/types.d.ts": "export {};\n",
    "project/node_modules/pkg/index.d.ts": "export {};\n",
    "project/types/existing/index.d.ts": "export {};\n",
  });
  const at = (...segments: string[]): string => path.join(root, ...segments);
  const open = async (
    base: string,
    events: "all" | "rename",
    preferredRoot?: string,
  ) => {
    const listeners = new Map<
      string,
      (eventType: string, filename: string | null) => void
    >();
    const scopes = new Map<string, TtscTrackedInputScope>([
      [at(base, "node_modules"), "presence"],
      [at(base, "types"), "children"],
      [at(base, "lib", "types.d.ts"), "content"],
    ]);
    const inputs = [...scopes.keys(), at(base, "missing", "candidate.ts")];
    const tracker = await createHostInputMutationTracker(
      inputs,
      {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        watch: (directory, listener) => {
          listeners.set(path.resolve(directory), listener);
          return { close: () => undefined };
        },
      },
      new Set(inputs),
      events,
      preferredRoot,
      scopes,
    );
    /** Deliver one event and report what it recorded. */
    return (
      directory: string,
      eventType: string,
      filename: string | null,
    ): "change" | "mutation" | undefined => {
      tracker.changes.clear();
      tracker.membershipChanged = false;
      const listener = listeners.get(path.resolve(directory));
      assert.ok(listener, `no watch was opened on ${directory}`);
      listener(eventType, filename);
      if (tracker.changes.size === 0) return undefined;
      return tracker.membershipChanged ? "mutation" : "change";
    };
  };
  const ledger = new TestFailureLedger();

  const external = await open("external", "all");
  for (const [directory, eventType, filename, expected] of [
    ["", "change", "node_modules", undefined],
    ["", "rename", "node_modules", "mutation"],
    ["", "rename", "missing", "mutation"],
    ["", "change", "unrelated", undefined],
    ["types", "rename", "added", "mutation"],
    ["types", "change", "existing", undefined],
    ["lib", "change", "types.d.ts", "change"],
    ["lib", "rename", "types.d.ts", "mutation"],
    ["lib", "rename", "sibling.d.ts", undefined],
    ["", "change", null, "mutation"],
  ] as const)
    ledger.row(`outside: ${eventType} of ${directory}/${filename}`, () =>
      assert.equal(
        external(at("external", directory), eventType, filename),
        expected,
      ),
    );

  const internal = await open("project", "all", at("project"));
  for (const [eventType, filename, expected] of [
    ["rename", "node_modules/.vitest-cache/entry", undefined],
    ["change", "node_modules/.vite-temp/config.mjs", undefined],
    ["change", "node_modules", undefined],
    ["rename", "node_modules", "mutation"],
    ["rename", "lib", "mutation"],
    ["change", "lib", undefined],
    ["rename", "types/added", "mutation"],
    ["rename", "types/existing/deep.d.ts", undefined],
    ["change", "missing/nested/candidate.ts", "change"],
    ["rename", "other/file.ts", undefined],
    ["change", null, "mutation"],
  ] as const)
    ledger.row(`inside: ${eventType} of ${filename}`, () =>
      assert.equal(internal(at("project"), eventType, filename), expected),
    );

  const renames = await open("project", "rename", at("project"));
  for (const [eventType, filename, expected] of [
    ["change", "lib/types.d.ts", undefined],
    ["rename", "missing", "mutation"],
    ["change", null, "mutation"],
  ] as const)
    ledger.row(`only renames: ${eventType} of ${filename}`, () =>
      assert.equal(renames(at("project"), eventType, filename), expected),
    );
  ledger.throwIfFailed("the events a tracker records");
}
