import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import type { ITtscProjectInputSnapshot } from "../../../../../packages/ttsc/src/structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies delegated workspace watch projects run through resident sessions,
 * receive exact coalesced change deltas, pass program files back to topology
 * refresh, run once when first reached, and close sessions alongside topologies
 * on eviction and shutdown.
 *
 * Running delegated workspace projects through cold synchronous one-shot builds
 * reloaded plugins and Programs on every edit. Retaining one resident session
 * per delegated project keeps incremental check hosts alive while preserving
 * replay and cleanup invariants. A project whose watch registers before its
 * first resident check needs no reloading second check (samchon/ttsc#2012).
 *
 * 1. Run an initial async cycle delegating A -> B and settle; require one session
 *    per project, one `{}` check each, and the topology's listing before it and
 *    its refresh with the check's `programFiles` after it.
 * 2. Replay an unchanged cycle with zero session runs.
 * 3. Emit a compiler source change on A and require A's session to receive the
 *    exact `changed` path and pass its `programFiles` to topology refresh.
 *    After a watcher's error, the same change is no longer told as complete and
 *    asks for a whole Program load.
 * 4. Emit a topology change on A, drop B from A's delegations, and require `{
 *    reload: true }` on A plus closure of both B's topology and session; then
 *    close the watch and verify aggregated shutdown rejection.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives WorkspaceProjectWatch.checksAsync, settle and close with recording session and topology factories and asserts exact change payloads, programFiles handoffs and close outcomes.
 * @evidence contracts/testing.md#independent-expectations Literal change objects, programFiles lists, delegation outputs and close counts are authored independently of the production class.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts a first check registered beforehand with no second check, unchanged replay, incremental source change, full topology reload, dropped-unit eviction and terminal shutdown error aggregation.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner calls this named export with a temporary consumer tsconfig directory and no real compiler subprocess or worker thread.
 */
export async function test_workspace_project_watch_runs_resident_sessions_and_passes_deltas(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-watch-resident-"),
  );
  const consumer = path.join(root, "tsconfig.json");
  fs.writeFileSync(consumer, "{}");
  const a = path.join(root, "packages", "a", "tsconfig.json");
  const b = path.join(root, "packages", "b", "tsconfig.json");
  const aSource = path.join(root, "packages", "a", "src", "index.ts");
  const delegations: Record<string, string[]> = { [a]: [b], [b]: [] };
  const topologies = new Map<string, RecordingTopology>();
  const sessions: RecordingSession[] = [];
  const sessionsByConfig = new Map<string, RecordingSession>();
  const changes: number[] = [];
  const errors: string[] = [];

  const watch = new WorkspaceProjectWatch(
    {},
    {
      onChange: () => changes.push(changes.length + 1),
      onError: (location) => errors.push(location),
      onFailure: (error) => {
        throw new Error("unexpected failure", { cause: error });
      },
    },
    {
      check: () => {
        throw new Error("sync check must not run in checksAsync");
      },
      checkAsync: async () => {
        throw new Error("one-shot checkAsync must not run with createSession");
      },
      createSession: () => {
        const session = new RecordingSession(
          (config) => {
            sessionsByConfig.set(config, session);
            return delegations[config] ?? [];
          },
          (config) => [path.join(path.dirname(config), "src", "index.ts")],
        );
        sessions.push(session);
        return session;
      },
      createTopology: (options, callbacks) => {
        const topology = new RecordingTopology(callbacks);
        topologies.set(options.tsconfig!, topology);
        return topology;
      },
    },
  );

  const cycle = (): Promise<TtscBuildResult> =>
    watch.checksAsync()(consumer, [a]);
  const expected = `ttsc: ${a}\na checked\nttsc: ${b}\nb checked\n`;

  assert.equal((await cycle()).stdout, expected);
  assert.equal(sessions.length, 2);
  assert.deepEqual(sessionsByConfig.get(a)!.changes, [{}]);
  assert.deepEqual(sessionsByConfig.get(b)!.changes, [{}]);
  // The cycle lists before each check; settle hands over the check's files.
  for (const config of [a, b])
    assert.deepEqual(topologies.get(config)!.refreshes, [
      { notify: false, programFiles: undefined, revision: undefined },
    ]);
  await watch.settle();
  for (const config of [a, b])
    assert.deepEqual(topologies.get(config)!.refreshes, [
      { notify: false, programFiles: undefined, revision: undefined },
      {
        notify: true,
        programFiles: [path.join(path.dirname(config), "src", "index.ts")],
        revision: 0,
      },
    ]);

  // A watch registered before the first check leaves nothing to verify.
  assert.deepEqual(sessionsByConfig.get(a)!.changes, [{}]);
  assert.deepEqual(sessionsByConfig.get(b)!.changes, [{}]);

  // Unchanged second cycle replays both without touching either session.
  assert.equal((await cycle()).stdout, expected);
  assert.equal(sessionsByConfig.get(a)!.changes.length, 1);
  assert.equal(sessionsByConfig.get(b)!.changes.length, 1);

  // Incremental source edit on A delivers exact changed path and feeds programFiles.
  topologies.get(a)!.revision = 4;
  topologies.get(a)!.callbacks.onInputChange({
    kind: "compiler",
    path: aSource,
  });
  assert.equal(changes.length, 1);
  assert.equal((await cycle()).stdout, expected);
  assert.deepEqual(sessionsByConfig.get(a)!.changes[1], {
    changed: [aSource],
    complete: true,
  });
  assert.equal(sessionsByConfig.get(b)!.changes.length, 1);
  await watch.settle();
  assert.deepEqual(topologies.get(a)!.refreshes.at(-1), {
    notify: true,
    programFiles: [aSource],
    revision: 4,
  });

  // A watcher that failed may have lost changes, so the next ones are not all.
  assert.deepEqual(errors, []);
  topologies.get(a)!.callbacks.onError(aSource, new Error("too many files"));
  assert.deepEqual(errors, [aSource]);
  topologies.get(a)!.callbacks.onInputChange({
    kind: "compiler",
    path: aSource,
  });
  assert.equal((await cycle()).stdout, expected);
  assert.deepEqual(sessionsByConfig.get(a)!.changes[2], {
    changed: [aSource],
    invalidate: true,
  });
  await watch.settle();

  // Topology change delivers reload: true; dropping B closes B's topology and session.
  delegations[a] = [];
  topologies.get(a)!.callbacks.onTopologyChange();
  assert.equal((await cycle()).stdout, `ttsc: ${a}\na checked\n`);
  assert.deepEqual(sessionsByConfig.get(a)!.changes[3], { reload: true });
  await watch.settle();
  assert.equal(topologies.get(b)!.closed, true);
  assert.equal(sessionsByConfig.get(b)!.closed, true);
  assert.equal(sessionsByConfig.get(a)!.closed, false);

  // Closing the watch closes remaining session and aggregates session close errors.
  sessionsByConfig.get(a)!.closeError = new Error(
    "resident session close boom",
  );
  await assert.rejects(
    () => watch.close(),
    (error: unknown) =>
      error instanceof AggregateError &&
      error.errors.some(
        (entry) =>
          entry instanceof Error &&
          entry.message === "resident session close boom",
      ),
  );
  assert.equal(topologies.get(a)!.closed, true);
  assert.equal(sessionsByConfig.get(a)!.closed, true);
}

class RecordingSession {
  public readonly changes: ResidentCheckWatchChange[] = [];
  public closed = false;
  public closeError: Error | undefined;

  public constructor(
    private readonly delegationsFor: (config: string) => readonly string[],
    private readonly programFilesFor: (config: string) => readonly string[],
  ) {}

  public async run(
    options: RunBuildOptions,
    change: ResidentCheckWatchChange = {},
  ): Promise<TtscBuildResult> {
    const config = options.tsconfig!;
    this.changes.push(change);
    await options.onProjectInputs?.({
      files: [],
      globs: [],
      root: path.dirname(config),
    } satisfies ITtscProjectInputSnapshot);
    const delegated = this.delegationsFor(config);
    if (delegated.length !== 0)
      options.checkWorkspaceProjects!(config, delegated);
    return {
      diagnostics: [],
      programFiles: this.programFilesFor(config),
      status: 0,
      stderr: "",
      stdout: `${path.basename(path.dirname(config))} checked\n`,
    };
  }

  public async close(): Promise<void> {
    this.closed = true;
    if (this.closeError !== undefined) throw this.closeError;
  }
}

class RecordingTopology implements ReturnType<
  WorkspaceProjectWatch.Operations["createTopology"]
> {
  public readonly refreshes: Array<{
    notify: boolean;
    programFiles?: readonly string[];
    revision?: number;
  }> = [];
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
    programFiles?: readonly string[],
    revision?: number,
  ): Promise<void> {
    this.refreshes.push({ notify, programFiles, revision });
  }

  public async setDescriptorInputs(): Promise<void> {}

  public async setExtraInputs(): Promise<void> {}

  public async setProjectInputs(): Promise<void> {}

  public async flushNotifications(): Promise<void> {}

  public async whenIdle(): Promise<void> {}

  public async close(): Promise<void> {
    this.closed = true;
  }
}
