import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  type IRecordedWatcher,
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a declaration whose directory holds the project is still observed.
 *
 * A workspace member's check consults the workspace root's manifests, so a
 * nested project publishes files whose directory contains the project itself. A
 * recursive root there would swallow the project's own root, which the ceiling
 * refuses; the declaration only needs that directory's immediate entries, so it
 * is observed through a non-recursive watch instead of being reported
 * unavailable and left dark.
 *
 * 1. Declare an existing and a missing workspace manifest beside the nested
 *    project and require shallow observation, no recursive ancestor and no
 *    unavailable report, then edit, create and touch an unrelated entry.
 * 2. Declare a file under a missing branch of the workspace, create the branch and
 *    require promotion to the branch's own recursive root.
 * 3. Declare the workspace root as a reload directory and require a new entry to
 *    announce a configuration change.
 * 4. Declare a glob rooted at the workspace and require the explicit unavailable
 *    report, since its descendants need a recursive watch.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the real WatchTopology.setProjectInputs with recorded fs.watch subscriptions and authored deliveries, and observes reported changes, unavailable roots, active recursive roots and the recursive flag of every subscription.
 * @evidence contracts/testing.md#independent-expectations The workspace layout, declared paths, expected change kinds and paths, and the rule that no recursive subscription may contain the project are literals built from TestProject directories, not read from the topology's bookkeeping.
 * @evidence contracts/testing.md#distinguishing-cases An existing manifest, a missing manifest, an unrelated sibling entry, a missing branch that later appears, a containing reload directory and a containing glob each take a distinct path; only the glob remains unavailable.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/watch; it drives the real WatchTopology over TestProject-owned directories with recorded subscriptions through the source adapter, with no compiler refresh, native build, product host or OS watcher.
 */
export async function test_watch_topology_observes_inputs_whose_directory_holds_the_project(): Promise<void> {
  const failures: Error[] = [];
  for (const run of [
    verifyWorkspaceManifests,
    verifyMissingBranchPromotion,
    verifyContainingReloadDirectory,
    verifyContainingGlobStaysUnavailable,
  ]) {
    try {
      await run();
    } catch (cause) {
      failures.push(new Error(run.name, { cause }));
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "inputs beside a nested project were not observed",
    );
}

async function verifyWorkspaceManifests(): Promise<void> {
  const harness = createHarness();
  const manifest = path.join(harness.workspace, "package.json");
  const missing = path.join(harness.workspace, "pnpm-workspace.yaml");
  const inside = path.join(harness.project, "docs", "guide.md");
  fs.writeFileSync(manifest, "{}\n", "utf8");
  fs.mkdirSync(path.dirname(inside), { recursive: true });
  const guide = "# guide\n" + "a".repeat(128 * 1024);
  fs.writeFileSync(inside, guide + "old\n", "utf8");
  try {
    harness.topology.setProjectInputs({
      root: harness.project,
      files: [manifest, missing, inside],
      globs: [],
    });
    await Promise.resolve();
    assert.deepEqual(harness.unavailable, [], "no declaration may go dark");
    assert.deepEqual(harness.errors, []);
    assertNoRecursiveAncestor(harness);
    assert.deepEqual(
      harness.roots(),
      [harness.project],
      "the project keeps its own recursive root",
    );
    assert.ok(
      harness.shallow(harness.workspace),
      "the workspace root is observed through its immediate entries",
    );

    fs.writeFileSync(manifest, '{ "name": "workspace" }\n', "utf8");
    await harness.expect(manifest, "change", "project");

    fs.writeFileSync(inside, guide + "new\n", "utf8");
    await harness.expect(inside, "change", "project");

    fs.writeFileSync(missing, "packages: []\n", "utf8");
    await harness.expect(missing, "rename", "project");

    const unrelated = path.join(harness.workspace, "watch.log");
    fs.writeFileSync(unrelated, "noise\n", "utf8");
    harness.deliver(unrelated, "change");
    await harness.settle();
    assert.deepEqual(
      harness.changes,
      [],
      "an undeclared sibling entry must not notify",
    );
  } finally {
    harness.topology.close();
  }
}

async function verifyMissingBranchPromotion(): Promise<void> {
  const harness = createHarness();
  const branch = path.join(harness.workspace, "config");
  const input = path.join(branch, "src", "settings.json");
  try {
    harness.topology.setProjectInputs({
      root: harness.project,
      files: [input],
      globs: [],
    });
    await Promise.resolve();
    assert.deepEqual(harness.unavailable, []);
    assertNoRecursiveAncestor(harness);
    assert.ok(
      harness.shallow(harness.workspace),
      "the missing branch is awaited from the workspace root",
    );

    fs.mkdirSync(path.dirname(input), { recursive: true });
    harness.deliver(branch, "rename");
    await waitFor(
      () => harness.roots().includes(branch),
      "the appeared branch takes its own recursive root",
      harness.deadline(),
    );
    assertNoRecursiveAncestor(harness);
    assert.equal(
      harness.shallow(harness.workspace),
      false,
      "the workspace watch retires once the branch owns the declaration",
    );

    fs.writeFileSync(input, "{}\n", "utf8");
    await harness.expect(input, "rename", "project");
    assert.deepEqual(harness.unavailable, []);
  } finally {
    harness.topology.close();
  }
}

async function verifyContainingReloadDirectory(): Promise<void> {
  const harness = createHarness();
  try {
    harness.topology.setProjectInputs({
      root: harness.project,
      files: [],
      globs: [],
      reloadDirectories: [harness.workspace],
    });
    await Promise.resolve();
    assert.deepEqual(harness.unavailable, []);
    assertNoRecursiveAncestor(harness);
    assert.ok(harness.shallow(harness.workspace));

    const modules = path.join(harness.workspace, "node_modules");
    fs.mkdirSync(modules);
    await harness.expect(modules, "rename", "config");
  } finally {
    harness.topology.close();
  }
}

async function verifyContainingGlobStaysUnavailable(): Promise<void> {
  const harness = createHarness();
  try {
    harness.topology.setProjectInputs({
      root: harness.project,
      files: [],
      globs: [path.join(harness.workspace, "**", "*.md")],
    });
    await Promise.resolve();
    assertNoRecursiveAncestor(harness);
    assert.deepEqual(
      harness.unavailable,
      [[harness.workspace]],
      "a glob's descendants need a recursive watch the ceiling refuses",
    );
    assert.equal(harness.shallow(harness.workspace), false);
  } finally {
    harness.topology.close();
  }
}

function assertNoRecursiveAncestor(harness: Harness): void {
  const swallowing = harness.watchers
    .filter((watcher) => watcher.active && watcher.recursive)
    .map((watcher) => watcher.location)
    .filter((location) => {
      const relative = path.relative(location, harness.project);
      return (
        relative !== "" &&
        !relative.startsWith("..") &&
        !path.isAbsolute(relative)
      );
    });
  assert.deepEqual(
    swallowing,
    [],
    "no recursive watch may contain the project",
  );
}

interface Harness {
  changes: WatchInputChange[];
  errors: string[];
  project: string;
  topology: WatchTopology;
  unavailable: string[][];
  watchers: IRecordedWatcher[];
  workspace: string;
  deadline(observed?: () => unknown): { check: () => void };
  deliver(entry: string, event: "change" | "rename"): void;
  expect(
    entry: string,
    event: "change" | "rename",
    kind: WatchInputChange["kind"],
  ): Promise<void>;
  roots(): string[];
  settle(): Promise<void>;
  shallow(location: string): boolean;
}

function createHarness(): Harness {
  const workspace = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-input-workspace-"),
  );
  const project = path.join(workspace, "test");
  // A JSON declaration can join the Program, so its change re-reads the
  // project's compiler inputs; a stub listing answers them with this source.
  const source = path.join(project, "src", "index.ts");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, "export {};\n", "utf8");
  fs.writeFileSync(
    path.join(project, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
    "utf8",
  );
  const changes: WatchInputChange[] = [];
  const errors: string[] = [];
  const unavailable: string[][] = [];
  let roots: string[] = [];
  const observed = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: project,
      files: [source],
      projectRoot: project,
      tsconfig: path.join(project, "tsconfig.json"),
    },
    {
      onError: (location, error) =>
        errors.push(
          `${location}: ${error instanceof Error ? error.stack : String(error)}`,
        ),
      onInputChange: (change) => changes.push(change),
      onProjectInputWatchRoots: (next) => {
        roots = [...next];
      },
      onProjectInputWatchUnavailable: (next) => {
        unavailable.push([...next]);
      },
      onTopologyChange: () => {
        throw new Error("project inputs must not alter compiler membership");
      },
    },
    observed.openDirectoryWatch,
    observed.openFileWatch,
    fs.readdirSync,
    () => [source],
  );
  const deadline = (observed?: () => unknown): { check: () => void } => {
    const limit = Date.now() + 10_000;
    return {
      check: () => {
        if (Date.now() > limit)
          throw new Error(
            `timed out${
              observed === undefined
                ? ""
                : ` with ${JSON.stringify(observed())}`
            }`,
          );
      },
    };
  };
  const deliver = (entry: string, event: "change" | "rename"): void =>
    deliverWatchEvent(observed.watchers, entry, event);
  return {
    changes,
    errors,
    project,
    topology,
    unavailable,
    watchers: observed.watchers,
    workspace,
    deadline,
    deliver,
    expect: async (entry, event, kind) => {
      deliver(entry, event);
      await waitFor(
        () =>
          changes.some(
            (change) =>
              change.kind === kind &&
              change.path !== undefined &&
              path.resolve(change.path) === entry,
          ),
        `${kind} change for ${entry}`,
        deadline(() => ({
          changes,
          errors: errors.map(String),
          unavailable,
        })),
      );
      changes.length = 0;
    },
    roots: () => roots,
    settle: () => new Promise((resolve) => setTimeout(resolve, 100)),
    shallow: (location) =>
      observed.watchers.some(
        (watcher) =>
          watcher.active &&
          watcher.recursive === false &&
          watcher.location === location,
      ),
  };
}
