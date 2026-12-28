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
 * Verifies an asynchronous cycle registers a newly reached project's watch
 * before its single resident check, and that an edit during that check is still
 * reported.
 *
 * Registering after the check cost a second compiler listing and a reloading
 * second check per new project (samchon/ttsc#2012). One ordered log per project
 * counts every listing, publication, check and refresh, so a change that brings
 * either cost back fails here.
 *
 * 1. Reach A, which delegates B, and require per project: a listing whose
 *    re-resolution waits for the check's report (#2016), one `{}` check that
 *    publishes plugin and project inputs before its read, begun and ended for
 *    the watch around those calls (#2305), then a refresh with the check's
 *    `programFiles`; settle and replay add nothing.
 * 2. Report an input edit, a stale workspace-ownership input and a membership
 *    change during three first checks; require a cycle request for each and
 *    exactly one recheck with the expected delta, which also publishes through
 *    its watch and runs no verifying check.
 * 3. Refuse one registration and fail one post-check refresh; require the error, a
 *    cycle request, no publication to the refused watch and a reload next
 *    cycle, after which the watch lists and the next edit's check publishes
 *    through it directly.
 * 4. Fail creation twice, then deliver a sibling edit and allow creation. Require
 *    just one automatic retry, reloads until registration, and a working watch
 *    after recovery. Repeat a creation failure on a returning project and
 *    require a separate retry for a refused refresh (#3313).
 * 5. Throw from a first check and require settle to hand the waiting watch the
 *    failed report (#2016), even if the membership revision moved during that
 *    check. Close while a registration lists and require no check, a closed
 *    watch and no registration of the queued sibling.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the production owner through `checksAsync`, `settle` and `close` with scripted session and topology operations whose calls land in one ordered log per project.
 * @evidence contracts/testing.md#independent-expectations The registration contract supplies the listing, publication before reading, single check and refresh with the check's Program files. The one allowed automatic retry and two explicit edits determine the recovery request count independently of the check log.
 * @evidence contracts/testing.md#distinguishing-cases A registration after the check, an unawaited publication, a reloading second check, a second listing, a settle-time republication, a lost mid-check edit or stale input, a refresh at a moved revision, a refused registration treated as watched, a swallowed refresh failure, a registration that lists twice instead of waiting for the report, a thrown check left unlisted, also at a moved revision, and a check started after close each change a logged count or order. `test_workspace_project_watch_rechecks_across_its_registration_window` owns the synchronous verify; `test_workspace_project_watch_runs_resident_sessions_and_passes_deltas` owns later deltas and eviction.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner calls this named export with a TestProject consumer config; no compiler subprocess, sidecar or watcher thread starts.
 */
export async function test_workspace_project_watch_registers_a_resident_project_before_its_first_check(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-watch-register-first-"),
  );
  const consumer = path.join(root, "tsconfig.json");
  fs.writeFileSync(consumer, "{}");
  const config = (name: string): string =>
    path.join(root, "packages", name, "tsconfig.json");
  const source = (target: string): string =>
    path.join(path.dirname(target), "src", "index.ts");
  const [
    a,
    b,
    edited,
    stale,
    moved,
    refused,
    failing,
    throwing,
    thrownMoved,
    closing,
    queued,
  ] = [
    "a",
    "b",
    "edited",
    "stale",
    "moved",
    "refused",
    "failing",
    "throwing",
    "thrownMoved",
    "closing",
    "queued",
  ].map(config) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const logs = new Map<string, string[]>();
  const log = (target: string): string[] => {
    let entries = logs.get(target);
    if (entries === undefined) logs.set(target, (entries = []));
    return entries;
  };
  const topologies = new Map<string, ScriptedTopology>();
  const during = new Map<
    string,
    (options: RunBuildOptions, topology: ScriptedTopology) => void
  >();
  const changes: string[] = [];
  const errors: string[] = [];
  const unavailable = config("unavailable");
  const sibling = config("sibling");
  const refuseCreation = new Set([unavailable]);
  let sessions = 0;
  let closedSessions = 0;
  const watch = new WorkspaceProjectWatch(
    {},
    {
      onChange: () => changes.push("change"),
      onError: (location, error) =>
        errors.push(
          `${path.basename(path.dirname(location))}: ${(error as Error).message}`,
        ),
      onFailure: (error) => {
        throw new Error("unexpected failure", { cause: error });
      },
    },
    {
      check: () => {
        throw new Error("the synchronous lane is not under test");
      },
      checkAsync: async () => {
        throw new Error("a resident session replaces the one-shot lane");
      },
      createSession: () => {
        ++sessions;
        return {
          run: async (
            options: RunBuildOptions,
            change: ResidentCheckWatchChange = {},
          ): Promise<TtscBuildResult> => {
            const target = options.tsconfig!;
            const entries = log(target);
            entries.push(`run ${JSON.stringify(change)}`);
            await options.onWatchInputs?.([
              path.join(path.dirname(target), "plugin.cjs"),
            ]);
            await options.onProjectInputs?.({
              files: [],
              globs: [],
              root: path.dirname(target),
            } satisfies ITtscProjectInputSnapshot);
            entries.push("read");
            during.get(target)?.(options, topologies.get(target)!);
            if (
              (target === throwing || target === thrownMoved) &&
              entries.length === 5
            )
              throw new Error("check threw");
            if (target === a) options.checkWorkspaceProjects!(target, [b]);
            return {
              diagnostics: [],
              programFiles: [source(target)],
              status: 0,
              stderr: "",
              stdout: "",
            };
          },
          close: async () => {
            ++closedSessions;
          },
        };
      },
      createTopology: (options, callbacks) => {
        if (refuseCreation.has(options.tsconfig!))
          throw new Error("creation refused");
        const topology = new ScriptedTopology(
          callbacks,
          log(options.tsconfig!),
        );
        topologies.set(options.tsconfig!, topology);
        if (options.tsconfig === refused) topology.refuseListing = true;
        if (options.tsconfig === failing) topology.failRefresh = true;
        if (options.tsconfig === closing)
          topology.gate = Promise.withResolvers<void>();
        return topology;
      },
    },
  );
  const cycle = async (configs: readonly string[]): Promise<void> => {
    const result = await watch.checksAsync()(consumer, configs);
    assert.equal(result.stderr, "");
    assert.equal(result.status, 0);
  };
  const firstCheck = (target: string): string[] => [
    "refresh:false+reportFollows",
    "run {}",
    "setExtraInputs plugin.cjs",
    "setProjectInputs",
    "read",
    `refresh:true@0 ${source(target)}`,
  ];

  // The cycle itself ends at the read; settle hands the watch the files.
  const inCycle = (target: string): string[] => firstCheck(target).slice(0, -1);

  // 1. Listing, one check publishing before its read, then the check's files.
  await cycle([a]);
  assert.deepEqual(log(a), inCycle(a), "no sibling waits for a watch refresh");
  assert.deepEqual(log(b), inCycle(b), "a delegated project registers too");
  assert.equal(sessions, 2);
  assert.deepEqual(
    topologies.get(a)!.builds,
    ["begin@1", "end@5"],
    "the watch learns when the check began, before its first call, and ended",
  );
  await watch.settle();
  assert.deepEqual(log(a), firstCheck(a));
  assert.deepEqual(log(b), firstCheck(b));
  await cycle([a]);
  await watch.settle();
  assert.deepEqual(log(a), firstCheck(a), "settle and replay add no work");
  assert.deepEqual(log(b), firstCheck(b));
  assert.deepEqual(changes, []);

  // 2. Edits made during a first check each request a cycle and one recheck.
  during.set(edited, (_options, topology) =>
    topology.callbacks.onInputChange({ kind: "project", path: source(edited) }),
  );
  during.set(stale, (options) => options.onStaleWatchInputs!());
  during.set(moved, (_options, topology) => {
    topology.revision = 1;
    topology.callbacks.onTopologyChange();
  });
  await cycle([edited, stale, moved]);
  during.clear();
  assert.deepEqual(changes, ["change", "change", "change"]);
  await watch.settle();
  assert.deepEqual(log(edited), firstCheck(edited));
  assert.deepEqual(log(stale), firstCheck(stale));
  assert.deepEqual(
    log(moved),
    inCycle(moved),
    "a check's files never land at a moved membership revision",
  );
  await cycle([edited, stale, moved]);
  await watch.settle();
  const recheck = (
    target: string,
    change: ResidentCheckWatchChange,
    revision: number,
  ): string[] => [
    `run ${JSON.stringify(change)}`,
    "setExtraInputs plugin.cjs",
    "setProjectInputs",
    "read",
    `refresh:true@${revision} ${source(target)}`,
  ];
  assert.deepEqual(
    log(edited).slice(6),
    recheck(
      edited,
      {
        changed: [source(edited)],
        external: [source(edited)],
        complete: true,
      },
      0,
    ),
  );
  assert.deepEqual(log(stale).slice(6), recheck(stale, {}, 0));
  assert.deepEqual(
    log(moved).slice(5),
    recheck(moved, { reload: true }, 1),
    "a recheck publishes through its watch and needs no verifying check",
  );
  assert.equal(changes.length, 3, "the rechecks found nothing new");

  // 3. A refused registration and a failed post-check refresh recover by reload.
  await cycle([refused, failing]);
  assert.deepEqual(log(refused), [
    "refresh:false+reportFollows",
    'run {"invalidate":true}',
    "read",
  ]);
  assert.deepEqual(errors, ["refused: listing refused"]);
  assert.equal(changes.length, 4, "a refusal requests the reloading cycle");
  await watch.settle();
  assert.deepEqual(log(failing), firstCheck(failing));
  assert.deepEqual(errors, [
    "refused: listing refused",
    "failing: refresh failed",
  ]);
  assert.equal(log(refused).length, 3, "settle publishes to no refused watch");
  await cycle([refused, failing]);
  await watch.settle();
  // The reload publishes and lists through the watch once, then checks again
  // for the window it was unwatched.
  assert.deepEqual(log(refused).slice(3), [
    'run {"reload":true}',
    "read",
    "setProjectInputs",
    "setExtraInputs plugin.cjs",
    `refresh:true@0 ${source(refused)}`,
    'run {"reload":true}',
    "read",
  ]);
  // The watch lists now, so the next edit publishes through it (#2012).
  topologies
    .get(refused)!
    .callbacks.onInputChange({ kind: "project", path: source(refused) });
  await cycle([refused]);
  await watch.settle();
  const afterLoss = (target: string): string[] =>
    recheck(
      target,
      {
        invalidate: true,
        changed: [source(target)],
        external: [source(target)],
      },
      0,
    );
  assert.deepEqual(
    log(refused).slice(10),
    afterLoss(refused),
    "a recovered watch takes resident checks directly",
  );
  assert.deepEqual(log(failing).slice(6), [
    'run {"reload":true}',
    "setExtraInputs plugin.cjs",
    "setProjectInputs",
    "read",
    `refresh:true@0 ${source(failing)}`,
  ]);

  // 4. A factory that throws leaves no watch to refresh on the next cycle.
  const requests = changes.length;
  const failures = errors.length;
  const pair = [unavailable, sibling];
  await cycle(pair);
  await watch.settle();
  assert.equal(changes.length, requests + 1, "retry creation once");
  await cycle(pair);
  await watch.settle();
  assert.equal(
    changes.length,
    requests + 1,
    "repeated topology creation failure scheduled another cycle",
  );
  assert.deepEqual(errors.slice(failures), [
    "unavailable: creation refused",
    "unavailable: creation refused",
  ]);
  assert.deepEqual(log(unavailable), [
    'run {"invalidate":true}',
    "read",
    'run {"reload":true}',
    "read",
  ]);
  assert.deepEqual(log(sibling), firstCheck(sibling));

  refuseCreation.delete(unavailable);
  topologies
    .get(sibling)!
    .callbacks.onInputChange({ kind: "project", path: source(sibling) });
  assert.equal(changes.length, requests + 2);
  await cycle(pair);
  await watch.settle();
  assert.deepEqual(log(unavailable).slice(4), [
    "refresh:false+reportFollows",
    ...recheck(unavailable, { reload: true }, 0),
  ]);
  const recovered = topologies.get(unavailable)!;
  recovered.callbacks.onInputChange({
    kind: "project",
    path: source(unavailable),
  });
  assert.equal(changes.length, requests + 3);
  await cycle(pair);
  await watch.settle();
  assert.deepEqual(log(unavailable).slice(10), afterLoss(unavailable));
  assert.equal(changes.length, requests + 3);

  // A returning project gets its own retry. If creation then succeeds but
  // listing fails, the attached watch still needs a cycle to recover.
  refuseCreation.add(refused);
  await cycle([refused]);
  await watch.settle();
  assert.equal(recovered.closed, true);
  assert.equal(changes.length, requests + 4);
  refuseCreation.delete(refused);
  await cycle([refused]);
  await watch.settle();
  assert.equal(changes.length, requests + 5);
  assert.deepEqual(errors.slice(failures + 2), [
    "refused: creation refused",
    "refused: listing refused",
  ]);
  await cycle([refused]);
  await watch.settle();
  assert.equal(changes.length, requests + 5);

  // 5. A check that threw reported no Program, so settle hands its watch the
  // failure, which lists while the registration waits (#2016).
  await watch
    .checksAsync()(consumer, [throwing])
    .catch(() => undefined);
  await watch.settle();
  assert.deepEqual(log(throwing), [
    ...inCycle(throwing),
    "refresh:true@0 +reportFailed",
  ]);
  await cycle([throwing]);
  await watch.settle();
  assert.deepEqual(log(throwing).slice(6), [
    'run {"reload":true}',
    "setExtraInputs plugin.cjs",
    "setProjectInputs",
    "read",
    `refresh:true@0 ${source(throwing)}`,
  ]);
  // A listing carries no report, so a membership change during that check
  // does not skip it (#2016).
  during.set(thrownMoved, (_options, topology) => {
    topology.revision = 1;
  });
  await watch
    .checksAsync()(consumer, [thrownMoved])
    .catch(() => undefined);
  during.clear();
  await watch.settle();
  assert.deepEqual(log(thrownMoved), [
    ...inCycle(thrownMoved),
    "refresh:true@0 +reportFailed",
  ]);

  // Closing during a registration starts no check and no later registration.
  const closingCycle = watch.checksAsync()(consumer, [closing, queued]);
  await waitUntil(() => log(closing).length === 1);
  const before = sessions;
  await watch.close();
  topologies.get(closing)!.gate!.resolve();
  const closed = await closingCycle;
  assert.equal(closed.stderr, "");
  assert.deepEqual(log(closing), ["refresh:false+reportFollows"]);
  assert.equal(topologies.get(closing)!.closed, true);
  assert.equal(topologies.has(queued), false);
  assert.equal(sessions, before);
  assert.equal(closedSessions, sessions);
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let turn = 0; turn < 1_000 && !predicate(); ++turn)
    await new Promise((resolve) => setImmediate(resolve));
  assert.ok(predicate(), "the awaited state never arrived");
}

class ScriptedTopology implements ReturnType<
  WorkspaceProjectWatch.Operations["createTopology"]
> {
  public revision = 0;
  public closed = false;
  public refuseListing = false;
  public failRefresh = false;
  public gate: PromiseWithResolvers<void> | undefined;

  public constructor(
    public readonly callbacks: WatchTopologyWorkerProtocol.Callbacks,
    private readonly entries: string[],
  ) {}

  public get membershipRevision(): number {
    return this.revision;
  }

  /** How many calls had been logged when each check began and ended. */
  public readonly builds: string[] = [];

  public beginBuild(): number {
    this.builds.push(`begin@${this.entries.length}`);
    return this.revision;
  }

  public endBuild(): void {
    this.builds.push(`end@${this.entries.length}`);
  }

  public async followUnresolvedImports(): Promise<void> {}

  public async refresh(
    notify: boolean,
    programFiles?: readonly string[],
    revision?: number,
    mode?: "reportFollows",
  ): Promise<void> {
    this.entries.push(
      (notify
        ? `refresh:true@${revision} ${(programFiles ?? []).join(",")}`
        : "refresh:false") + (mode === undefined ? "" : `+${mode}`),
    );
    await this.gate?.promise;
    if (!notify && this.refuseListing) {
      this.refuseListing = false;
      throw new Error("listing refused");
    }
    if (notify && this.failRefresh) {
      this.failRefresh = false;
      throw new Error("refresh failed");
    }
  }

  public async setDescriptorInputs(): Promise<void> {}

  // Each publication settles a turn later, so an unawaited one would log
  // after the check's read.
  public async setExtraInputs(inputs: readonly string[]): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    this.entries.push(
      `setExtraInputs ${inputs.map((input) => path.basename(input)).join(",")}`,
    );
  }

  public async setProjectInputs(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    this.entries.push("setProjectInputs");
  }

  public async flushNotifications(): Promise<void> {}

  public async whenIdle(): Promise<void> {}

  public async close(): Promise<void> {
    this.closed = true;
  }
}
