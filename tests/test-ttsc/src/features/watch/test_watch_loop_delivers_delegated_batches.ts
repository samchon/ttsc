import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";

import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import { runWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/runWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredOwnerThread } from "../../internal/AuthoredOwnerThread";

/**
 * Verifies that delegated projects deliver their own batches before a build. A
 * reply from the root port cannot order another port's messages (#3294).
 *
 * 1. Expire the timer between two edits on one port and let the root reply.
 * 2. Join another project during delivery. Keep the third project quiet.
 * 3. Drop a project that announced an edit and check the next delivery.
 * 4. Close or refuse a pending delivery and require no further build.
 *
 * @evidence contracts/testing.md#behavioral-verification The real watch loop and workspace owner deliver edits to resident sessions through their ordinary callbacks.
 * @evidence contracts/testing.md#independent-expectations Each port has its own authored reply. The source edits determine the expected deltas, and the untouched project has no reason to be asked.
 * @evidence contracts/testing.md#distinguishing-cases Repeated changes, a late project, an evicted owner, a refused delivery and shutdown distinguish which ports can hold or fail the build.
 * @evidence contracts/testing.md#execution-ownership This ordinary unit supplies the topologies, sessions, process and signals. No native watcher or worker starts.
 */
export async function test_watch_loop_delivers_delegated_batches(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": "{}",
      "a/tsconfig.json": "{}",
      "b/tsconfig.json": "{}",
      "c/tsconfig.json": "{}",
    }),
  );
  const config = (name: string) => path.join(root, name, "tsconfig.json");
  const a = config("a");
  const b = config("b");
  const c = config("c");
  const consumer = config(".");
  const file = (project: string, name: string) =>
    path.join(path.dirname(project), name);
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  for (const outcome of ["deliver", "close", "refuse"] as const) {
    const calls: string[] = [];
    const checks: [string, ResidentCheckWatchChange][] = [];
    const builds: ResidentCheckWatchChange[] = [];
    const errors: string[] = [];
    const signals = new Map<string, () => void>();
    const stopped = Promise.withResolvers<void>();
    const ports = new Map<string, WatchTopologyWorkerProtocol.Callbacks>();
    const pending = new Map<string, PromiseWithResolvers<void>>();
    let projects = [a, b, c];
    let clock = 0;
    const edit = (project: string, name: string) =>
      ports.get(project)!.onInputChange({
        kind: "compiler",
        path: file(project, name),
      });
    // A batch ends in steps. End its timers until it asks for a delivery or
    // starts a build.
    const expire = async (done: () => boolean) => {
      while (!done()) {
        await expireTimer(60);
        await turn();
      }
    };
    const topology = (
      project: string,
      callbacks: WatchTopologyWorkerProtocol.Callbacks,
    ) => {
      ports.set(project, callbacks);
      return {
        membershipRevision: 0,
        beginBuild: () => 0,
        endBuild: () => {},
        followUnresolvedImports: async () => {},
        refresh: async () => {},
        setDescriptorInputs: async () => {},
        setExtraInputs: async () => {},
        setProjectInputs: async () => {},
        close: async () => {},
        whenIdle: async () => assert.fail("delivery must not wait for idle"),
        flushNotifications: async () => {
          calls.push(project);
          if (project === consumer) return;
          const reply = Promise.withResolvers<void>();
          pending.set(project, reply);
          await reply.promise;
        },
      };
    };
    const host = Object.assign(new EventEmitter(), {
      connected: true,
      disconnect: () => stopped.resolve(),
      env: {},
      exitCode: undefined as number | undefined,
      stdout: Object.assign(new EventEmitter(), { write: () => true }),
      stderr: Object.assign(new EventEmitter(), {
        write: (text: string) => errors.push(text),
      }),
    });
    const result = { status: 0, stdout: "", stderr: "", diagnostics: [] };
    type Edges = NonNullable<Parameters<typeof runWatch>[3]>;
    runWatch(
      parseTtscBuildArgs(["--cwd", root, "--watch"]),
      false,
      async () => assert.fail("unexpected file build"),
      {
        // The guard releases one timer per request from expire().
        delay: (run, milliseconds) =>
          setTimeout(() => {
            clock += milliseconds;
            run();
          }, 60),
        now: () => clock,
        waited: () => 0,
        hold: (signal, listener) => {
          signals.set(signal, listener);
          return () => void signals.delete(signal);
        },
        host: host as unknown as Edges["host"],
        pool: () =>
          new ResidentCheckProcessPool(
            undefined,
            () => new AuthoredOwnerThread().worker,
          ),
        topology: (_, callbacks) =>
          topology(consumer, callbacks) as unknown as ReturnType<
            Edges["topology"]
          >,
        session: () => ({
          close: async () => {},
          judgeRewrite: async () => "same",
          membership: async () => "unknown",
          unresolvedLookups: async () => undefined,
          run: async (request, change = {}) => {
            builds.push(change);
            if (builds.length === 3) {
              // B asks for a cycle while this build drops it.
              edit(b, "late.ts");
              projects = [a, c];
            }
            return request.checkWorkspaceProjectsAsync!(consumer, projects);
          },
        }),
        workspace: (options, callbacks) =>
          new WorkspaceProjectWatch(options, callbacks, {
            check: () => assert.fail("unexpected one-shot check"),
            checkAsync: async () => assert.fail("unexpected one-shot check"),
            createSession: () => ({
              close: async () => {},
              run: async (request, change = {}) => {
                checks.push([request.tsconfig!, change]);
                return result;
              },
            }),
            createTopology: (options, callbacks) =>
              topology(options.tsconfig!, callbacks),
          }),
      },
    );
    try {
      await turn();
      assert.deepEqual(checks.splice(0), [
        [a, {}],
        [b, {}],
        [c, {}],
      ]);
      edit(a, "first.ts");
      await expire(() => calls.length !== 0 || builds.length !== 1);
      assert.equal(
        builds.length,
        1,
        "started before the delegated worker delivered its batch",
      );
      assert.deepEqual(calls, [consumer, a]);
      edit(a, "second.ts");
      ports.get(b)!.onTopologyChange();
      if (outcome === "deliver") {
        pending.get(a)!.resolve();
        await turn();
        assert.equal(builds.length, 1);
        assert.deepEqual(calls.splice(0), [consumer, a, b]);
        pending.get(b)!.resolve();
        await turn();
        // The delivery brought changes, so the batch waits once more.
        await expire(() => builds.length !== 1);
        assert.deepEqual(calls.splice(0), [consumer]);
        assert.deepEqual(builds, [{}, { delegated: true }]);
        assert.deepEqual(checks.splice(0), [
          [
            a,
            {
              complete: true,
              changed: [file(a, "first.ts"), file(a, "second.ts")],
            },
          ],
          [b, { reload: true }],
        ]);
        edit(consumer, "root.ts");
        await expire(() => builds.length === 4);
        assert.deepEqual(calls, [consumer, consumer]);
        assert.deepEqual(checks, []);
      } else {
        if (outcome === "close") signals.get("SIGINT")!();
        pending.get(a)!.reject(new Error("delivery failed"));
        pending.get(b)!.reject(new Error("another delivery failed"));
        await turn();
        assert.equal(errors.length, outcome === "close" ? 0 : 1);
        await stopped.promise;
        assert.equal(host.exitCode, outcome === "close" ? 0 : 2);
        assert.equal(builds.length, 1);
      }
      assert.deepEqual(
        errors,
        outcome === "refuse" ? ["delivery failed\n"] : [],
      );
    } finally {
      signals.get("SIGINT")?.();
      for (const reply of pending.values()) reply.resolve();
      await stopped.promise;
    }
  }
}
