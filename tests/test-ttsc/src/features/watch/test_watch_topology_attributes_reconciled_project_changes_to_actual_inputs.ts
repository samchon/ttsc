import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { settleWatchEvents } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a project-input event reports what its own path changed, never
 * another input's change under a stale name.
 *
 * A late event for admitted bytes can arrive while a different member has
 * changed. It must neither attribute that member to the old event nor let a
 * stale selection filename turn ordinary data into a reload, and the member's
 * own event must still find the change (samchon/ttsc#2148).
 *
 * 1. Deliver a stale event for an admitted file, also one that is a reload file:
 *    nothing is reported.
 * 2. Deliver each changed member's own event: each is reported once under its own
 *    path, also when two members changed together.
 * 3. Preserve a directory event that contains all newly created glob members,
 *    including the resolution-directory digest its creation also moves.
 * 4. Report an unselected entry of a reload directory for its own directory only,
 *    beside another changed directory and beside a changed member.
 *
 * @evidence contracts/testing.md#behavioral-verification Real project-input scans over authored file bytes report nothing for a stale name, each changed member once under its own path, and retain actual directory causality.
 * @evidence contracts/testing.md#independent-expectations Literal file paths, authored byte transitions and explicit event delivery order establish the changed inputs; expected project versus config events do not derive from topology output.
 * @evidence contracts/testing.md#distinguishing-cases Existing-byte changes, a newly created exact member, stale selection names, multiple sibling deltas and a glob-directory creation with an ancestor resolution digest distinguish notification causality from observer attention. Entries of two reload directories and a member beside one keep separate reports.
 * @evidence contracts/testing.md#execution-ownership This source unit invokes the actual WatchTopology with owned subscription operations and real temporary input files. It performs no compiler refresh, native build or real filesystem subscription.
 */
export async function test_watch_topology_attributes_reconciled_project_changes_to_actual_inputs(): Promise<void> {
  const failures: unknown[] = [];
  for (const scenario of [
    "content",
    "creation",
    "selection",
    "multiple",
    "directory",
    "unselected",
    "unrelated-directories",
    "mixed",
  ] as const) {
    try {
      await verifyScenario(scenario);
    } catch (error) {
      failures.push(new Error(scenario, { cause: error }));
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "project-input attribution scenarios failed",
    );
}

async function verifyScenario(
  scenario:
    | "content"
    | "creation"
    | "selection"
    | "multiple"
    | "directory"
    | "unselected"
    | "unrelated-directories"
    | "mixed",
): Promise<void> {
  const directoryOnly =
    scenario === "unselected" || scenario === "unrelated-directories";
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-project-input-attribution-"),
  );
  const attention = path.join(root, "attention.md");
  const dataRoot = path.join(root, "data");
  const first = directoryOnly
    ? path.join(root, "untracked.md")
    : path.join(dataRoot, "first.md");
  const second = path.join(dataRoot, "second.md");
  const resolutionRoot = path.join(root, "resolution");
  fs.writeFileSync(attention, "already admitted\n");
  if (scenario !== "directory") fs.mkdirSync(dataRoot);
  if (scenario !== "creation" && scenario !== "directory" && !directoryOnly)
    fs.writeFileSync(first, "before\n");
  if (scenario === "multiple") fs.writeFileSync(second, "before\n");
  if (scenario === "mixed") fs.mkdirSync(resolutionRoot);
  const changes: WatchInputChange[] = [];
  const watchers: {
    location: string;
    listener: fs.WatchListener<string>;
    closed: boolean;
  }[] = [];
  const openFileWatch = ((
    location: fs.PathLike,
    _options: fs.WatchOptions,
    listener: fs.WatchListener<string>,
  ) => {
    const entry = { location: String(location), listener, closed: false };
    watchers.push(entry);
    return {
      close: () => {
        entry.closed = true;
      },
      on() {
        return this;
      },
    } as unknown as fs.FSWatcher;
  }) as typeof fs.watch;
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => {
        throw new Error("unexpected compiler refresh");
      },
    },
    (location, recursive, listener) =>
      watchDirectoryThroughFsWatch(
        location,
        recursive,
        listener,
        openFileWatch,
      ),
    openFileWatch,
  );
  const deliver = (location: string): void => {
    const watcher = watchers.find(
      (entry) => !entry.closed && entry.location === root,
    );
    assert.ok(watcher, "the authored root has no live subscription");
    watcher.listener("change", path.relative(root, location));
  };
  try {
    topology.setProjectInputs({
      root,
      files:
        scenario === "directory" || directoryOnly
          ? [attention]
          : [attention, first, ...(scenario === "multiple" ? [second] : [])],
      globs:
        scenario === "directory" ? [path.join(dataRoot, "**", "*.md")] : [],
      reloadFiles: scenario === "selection" ? [attention] : [],
      reloadDirectories:
        scenario === "mixed"
          ? [resolutionRoot]
          : directoryOnly
            ? [root, dataRoot]
            : scenario === "directory"
              ? [root]
              : [],
    });
    await Promise.resolve();
    assert.deepEqual(changes, []);
    if (scenario === "directory") fs.mkdirSync(dataRoot);
    fs.writeFileSync(first, "after\n");
    if (
      scenario === "multiple" ||
      scenario === "directory" ||
      scenario === "unrelated-directories"
    )
      fs.writeFileSync(second, "after\n");
    if (scenario === "mixed")
      fs.writeFileSync(path.join(resolutionRoot, "unselected.md"), "after\n");
    // Attention for admitted bytes claims no other member's change.
    if (scenario !== "directory" && scenario !== "mixed" && !directoryOnly) {
      deliver(attention);
      await settleWatchEvents();
      assert.deepEqual(changes, [], "a stale event must report nothing");
    }
    const unselected = path.join(resolutionRoot, "unselected.md");
    // Each changed path's own event, and what it must report.
    const events: [string, WatchInputChange][] =
      scenario === "directory"
        ? [[dataRoot, { kind: "project", path: dataRoot }]]
        : directoryOnly
          ? [
              [first, { kind: "config", path: first }],
              ...(scenario === "unrelated-directories"
                ? ([[second, { kind: "config", path: second }]] as [
                    string,
                    WatchInputChange,
                  ][])
                : []),
            ]
          : [
              [first, { kind: "project", path: first }],
              ...(scenario === "multiple"
                ? ([[second, { kind: "project", path: second }]] as [
                    string,
                    WatchInputChange,
                  ][])
                : scenario === "mixed"
                  ? ([[unselected, { kind: "config", path: unselected }]] as [
                      string,
                      WatchInputChange,
                    ][])
                  : []),
            ];
    const expected: WatchInputChange[] = [];
    for (const [location, change] of events) {
      deliver(location);
      await settleWatchEvents();
      expected.push(change);
      assert.deepEqual(changes, expected, `the event of ${location}`);
    }
    for (const location of [first, second])
      if (fs.existsSync(location)) deliver(location);
    await settleWatchEvents();
    assert.deepEqual(
      changes,
      expected,
      "later member notifications must not repeat admitted bytes",
    );
  } finally {
    topology.close();
  }
  assert.ok(
    watchers.every((entry) => entry.closed),
    "owner close left a subscription live",
  );
}
