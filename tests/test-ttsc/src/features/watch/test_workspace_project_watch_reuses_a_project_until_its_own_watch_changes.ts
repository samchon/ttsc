import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import type { ITtscProjectInputSnapshot } from "../../../../../packages/ttsc/src/structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watched delegated project keeps its check result until its own
 * watch reports a change, and is closed once no cycle reaches it.
 *
 * A watch cycle runs the delegated checks a one-shot check runs
 * (samchon/ttsc#1994); rechecking every unchanged sibling on every cycle would
 * multiply the watch's cost by the workspace size.
 *
 * 1. Delegate A from the consumer, and B from A, and settle the first cycle.
 * 2. Run a second cycle and require both results and no new check.
 * 3. Report a change on A's watch and require a recheck of A alone.
 * 4. Settle a thrown cycle and require both watches kept; then stop A's delegation
 *    and require B's watch to close.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the production owner through its cycle hook and settle step with recording check and topology operations, and compares the assembled cycle output, the checks run and the topology calls.
 * @evidence contracts/testing.md#independent-expectations Each project's output, delegations and input snapshot are authored by the recording check, so the expected output, recheck set and published inputs are literal.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged cycle replays A's delegation to B without checks; a change on A rechecks only A and refreshes A at the revision its check saw; a thrown cycle closes nothing; a dropped delegation in a completed cycle closes B while A stays watched.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls this named export. The consumer config exists in a TestProject allocation because the cycle hook resolves its directory natively; no compiler or watcher thread starts.
 */
export async function test_workspace_project_watch_reuses_a_project_until_its_own_watch_changes(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-watch-reuse-"),
  );
  const consumer = path.join(root, "tsconfig.json");
  fs.writeFileSync(consumer, "{}");
  const a = path.join(root, "packages", "a", "tsconfig.json");
  const b = path.join(root, "packages", "b", "tsconfig.json");
  const delegations: Record<string, string[]> = { [a]: [b], [b]: [] };
  const checks: string[] = [];
  const asyncChecks: string[] = [];
  const run = (options: RunBuildOptions): TtscBuildResult => {
    const config = options.tsconfig!;
    options.onProjectInputs?.(snapshot(config));
    options.onWorkspaceInputs?.({
      [path.join(root, "pnpm-workspace.yaml")]: "file",
    });
    if (delegations[config]!.length !== 0)
      options.checkWorkspaceProjects!(config, delegations[config]!);
    return {
      diagnostics: [],
      status: 0,
      stderr: "",
      stdout: `${path.basename(path.dirname(config))} checked\n`,
    };
  };
  const topologies = new Map<string, RecordingTopology>();
  const changes: string[] = [];
  const watch = new WorkspaceProjectWatch(
    {},
    {
      onChange: () => changes.push("change"),
      onError: (location, error) => {
        throw new Error(`unexpected error on ${location}`, { cause: error });
      },
      onFailure: (error) => {
        throw new Error("unexpected failure", { cause: error });
      },
    },
    {
      check: (options) => {
        checks.push(options.tsconfig!);
        return run(options);
      },
      checkAsync: async (options) => {
        asyncChecks.push(options.tsconfig!);
        return run(options);
      },
      createTopology: (options, callbacks) => {
        const topology = new RecordingTopology(callbacks);
        topologies.set(options.tsconfig!, topology);
        return topology;
      },
    },
  );
  const cycle = (): TtscBuildResult => watch.checks()(consumer, [a]);
  const expected = `ttsc: ${a}\na checked\nttsc: ${b}\nb checked\n`;

  assert.equal(cycle().stdout, expected);
  assert.deepEqual(checks, [a, b]);
  await watch.settle();
  assert.deepEqual([...topologies.keys()], [a, b]);
  for (const config of [a, b]) {
    const topology = topologies.get(config)!;
    assert.deepEqual(topology.calls, [
      "refresh:false",
      `setProjectInputs:${path.join(root, "pnpm-workspace.yaml")}`,
    ]);
  }
  assert.deepEqual(asyncChecks, [a, b], "each new watch is checked once more");
  assert.deepEqual(changes, [], "an unchanged second check starts no cycle");

  assert.equal(cycle().stdout, expected);
  assert.deepEqual(checks, [a, b], "an unchanged cycle replays both results");
  await watch.settle();
  assert.equal(topologies.get(a)!.calls.length, 2);

  topologies.get(a)!.revision = 7;
  topologies.get(a)!.callbacks.onInputChange({
    kind: "project",
    path: path.join(root, "packages", "a", "src", "index.ts"),
  });
  assert.deepEqual(changes, ["change"]);
  assert.equal(cycle().stdout, expected);
  assert.deepEqual(checks, [a, b, a], "only the changed project is rechecked");
  await watch.settle();
  assert.deepEqual(topologies.get(a)!.calls.slice(2), ["refresh:true@7"]);
  assert.deepEqual(
    asyncChecks,
    [a, b],
    "unchanged inputs need no second check",
  );

  // A cycle that threw reached nothing, but says nothing about delegation.
  await watch.settle(false);
  assert.equal(topologies.get(b)!.closed, false, "a thrown cycle closes none");
  assert.equal(cycle().stdout, expected);
  assert.deepEqual(checks, [a, b, a], "the kept projects are still replayed");
  await watch.settle();

  delegations[a] = [];
  topologies.get(a)!.callbacks.onTopologyChange();
  assert.equal(cycle().stdout, `ttsc: ${a}\na checked\n`);
  await watch.settle();
  assert.equal(topologies.get(b)!.closed, true, "an unreached project closes");
  assert.equal(topologies.get(a)!.closed, false);
  await watch.close();
  assert.equal(topologies.get(a)!.closed, true);

  function snapshot(config: string): ITtscProjectInputSnapshot {
    return { files: [], globs: [], root: path.dirname(config) };
  }
}

class RecordingTopology implements ReturnType<
  WorkspaceProjectWatch.Operations["createTopology"]
> {
  public readonly calls: string[] = [];
  public revision = 0;
  public closed = false;

  public constructor(
    public readonly callbacks: WatchTopologyWorkerProtocol.Callbacks,
  ) {}

  public get membershipRevision(): number {
    return this.revision;
  }

  public beginBuild(): number {
    return this.revision;
  }

  public endBuild(): void {}

  public async followUnresolvedImports(): Promise<void> {}

  public async refresh(
    notify: boolean,
    _programFiles?: readonly string[],
    revision?: number,
  ): Promise<void> {
    this.calls.push(
      `refresh:${notify}${revision === undefined ? "" : `@${revision}`}`,
    );
  }

  public async setDescriptorInputs(): Promise<void> {
    this.calls.push("setDescriptorInputs");
  }

  public async setExtraInputs(): Promise<void> {
    this.calls.push("setExtraInputs");
  }

  public async setProjectInputs(
    inputs: ITtscProjectInputSnapshot,
  ): Promise<void> {
    this.calls.push(`setProjectInputs:${inputs.files.join(",")}`);
  }

  public async flushNotifications(): Promise<void> {}

  public async whenIdle(): Promise<void> {}

  public async close(): Promise<void> {
    this.closed = true;
  }
}
