import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a delegated project is checked again after its watch registers, and
 * that only a result no later change overtook replaces the stored one.
 *
 * A project's first check runs before its watchers exist, so an edit between
 * the check's reads and the registration is seen only by checking again
 * (samchon/ttsc#1994).
 *
 * 1. Register A with a second check that differs, then B with one that a change
 *    overtakes while it runs.
 * 2. Refuse C's first registration and require an error, a recheck next cycle and
 *    a second check once its watch registers. A later cycle checks C again,
 *    because its watch may have missed a change (samchon/ttsc#2991).
 * 3. Close with two failing topologies, then settle a cycle after close.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the production owner through its cycle hook, settle step and close with controllable check and topology operations, and compares the replayed results, callbacks and closing failure.
 * @evidence contracts/testing.md#independent-expectations Each check's output is authored per call, so which result a later cycle replays identifies which check the owner stored.
 * @evidence contracts/testing.md#distinguishing-cases A differing second check replaces the result and requests a cycle; an identical one does not; a change during the second check discards it; a refused registration reports an error and leaves the project to be rechecked; a reused project starts no second check; close aggregates every closing failure; settle after close registers nothing.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls this named export. The consumer config exists in a TestProject allocation because the cycle hook resolves its directory natively; no compiler or watcher thread starts.
 */
export async function test_workspace_project_watch_rechecks_across_its_registration_window(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-watch-window-"),
  );
  const consumer = path.join(root, "tsconfig.json");
  fs.writeFileSync(consumer, "{}");
  const config = (name: string) =>
    path.join(root, "packages", name, "tsconfig.json");
  const [a, b, c] = [config("a"), config("b"), config("c")];
  const outputs: Record<string, string[]> = {
    [a]: ["a first\n", "a edited\n", "a closed\n"],
    [b]: [
      "b first\n",
      "b overtaken\n",
      "b rechecked\n",
      "b again\n",
      "b again\n",
    ],
    [c]: ["c first\n", "c rechecked\n", "c rechecked\n", "c later\n"],
  };
  const run = (options: RunBuildOptions): TtscBuildResult => {
    const target = options.tsconfig!;
    options.onProjectInputs?.({
      files: [],
      globs: [],
      root: path.dirname(target),
    });
    const stdout = outputs[target]!.shift();
    assert.ok(stdout, `unplanned check of ${target}`);
    return { diagnostics: [], status: 0, stderr: "", stdout };
  };
  const pending = new Map<string, PromiseWithResolvers<void>>();
  const asyncChecks: string[] = [];
  const topologies = new Map<string, ControlledTopology>();
  let created = 0;
  const changes: string[] = [];
  const errors: string[] = [];
  const watch = new WorkspaceProjectWatch(
    {},
    {
      onChange: () => changes.push("change"),
      onError: (location, error) =>
        errors.push(`${location}: ${(error as Error).message}`),
      onFailure: (error) => {
        throw new Error("unexpected failure", { cause: error });
      },
    },
    {
      check: run,
      checkAsync: async (options) => {
        const target = options.tsconfig!;
        asyncChecks.push(target);
        await pending.get(target)?.promise;
        return run(options);
      },
      createTopology: (options, callbacks) => {
        ++created;
        const topology = new ControlledTopology(
          callbacks,
          options.tsconfig === c && !topologies.has(c),
        );
        topologies.set(options.tsconfig!, topology);
        return topology;
      },
    },
  );
  const cycle = (configs: readonly string[]): string =>
    watch.checks()(consumer, configs).stdout;

  // A's second check sees an edit the first check missed.
  assert.equal(cycle([a]), `ttsc: ${a}\na first\n`);
  await watch.settle();
  assert.deepEqual(asyncChecks, [a]);
  assert.deepEqual(
    changes,
    ["change"],
    "a differing second check asks for a cycle",
  );
  assert.equal(
    cycle([a]),
    `ttsc: ${a}\na edited\n`,
    "the second result is stored",
  );
  await watch.settle();
  assert.deepEqual(asyncChecks, [a], "a reused project is not checked again");

  // B's watch reports a change while its second check is still running.
  const overtaken = Promise.withResolvers<void>();
  pending.set(b, overtaken);
  assert.equal(cycle([b]), `ttsc: ${b}\nb first\n`);
  const settling = watch.settle();
  await waitUntil(() => asyncChecks.length === 2);
  topologies.get(b)!.callbacks.onInputChange({ kind: "project" });
  overtaken.resolve();
  await settling;
  assert.deepEqual(
    changes,
    ["change", "change"],
    "only the overtaking change asks for a cycle",
  );
  assert.equal(
    cycle([b]),
    `ttsc: ${b}\nb rechecked\n`,
    "an overtaken second check is discarded and the project rechecked",
  );
  await watch.settle();

  // C's watch refuses its first registration.
  assert.equal(cycle([c]), `ttsc: ${c}\nc first\n`);
  await watch.settle();
  assert.deepEqual(errors, [`${c}: registration refused`]);
  assert.equal(asyncChecks.includes(c), false);
  assert.equal(
    cycle([c]),
    `ttsc: ${c}\nc rechecked\n`,
    "a project without a registered watch is rechecked",
  );
  await watch.settle();
  assert.deepEqual(asyncChecks.slice(2), [c], "its registration checks again");
  assert.deepEqual(
    changes,
    ["change", "change"],
    "an identical check is quiet",
  );

  // C's cycles did not reach B, so B registers anew beside C. The stored result
  // of C never stands again after its watch refused.
  assert.equal(cycle([b, c]), `ttsc: ${b}\nb again\nttsc: ${c}\nc later\n`);
  await watch.settle();
  topologies.get(b)!.closeFailure = new Error("b close");
  topologies.get(c)!.closeFailure = new Error("c close");
  await assert.rejects(watch.close(), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors.map((cause: Error) => cause.message).sort(), [
      "b close",
      "c close",
    ]);
    return true;
  });
  const before = created;
  cycle([a]);
  await watch.settle();
  assert.equal(created, before, "settle after close registers nothing");
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let turn = 0; turn < 1_000 && !predicate(); ++turn)
    await new Promise((resolve) => setImmediate(resolve));
  assert.ok(predicate(), "the awaited state never arrived");
}

class ControlledTopology implements ReturnType<
  WorkspaceProjectWatch.Operations["createTopology"]
> {
  public closeFailure: Error | undefined;
  public readonly membershipRevision = 0;

  public constructor(
    public readonly callbacks: WatchTopologyWorkerProtocol.Callbacks,
    private refuse: boolean,
  ) {}

  public beginBuild(): number {
    return this.membershipRevision;
  }

  public endBuild(): void {}

  public async followUnresolvedImports(): Promise<void> {}

  public async refresh(): Promise<void> {
    if (!this.refuse) return;
    this.refuse = false;
    throw new Error("registration refused");
  }

  public async setDescriptorInputs(): Promise<void> {}

  public async setExtraInputs(): Promise<void> {}

  public async setProjectInputs(): Promise<void> {}

  public async flushNotifications(): Promise<void> {}

  public async whenIdle(): Promise<void> {}

  public async close(): Promise<void> {
    if (this.closeFailure) throw this.closeFailure;
  }
}
