import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the launcher's side of a watch leaves an input to a later build once
 * two builds in a row changed it (samchon/ttsc#3903).
 *
 * The load of a build can write a file that the watch follows. A build at once
 * for each such change never lets the watch rest.
 *
 * 1. Change an input during a build, twice: both ask at once. Change it during the
 *    next builds: each asks once, after 1, 2 and 4 seconds.
 * 2. Change it before a build, after one, or without a time, and during builds
 *    that do not follow each other: each asks at once. A change one tick of the
 *    Windows clock after a build still belongs to it. A drive whose clock is
 *    behind tells two times, and the later one decides.
 * 3. Let the first of two changes that wait ask for a new Program: the request
 *    still does after the second. A source at the same path leaves it alone.
 * 4. Let such a change move the worker's revision: the revision of the launcher
 *    stays, and the report of the build names the worker's. A report that
 *    crossed the change is posted again, without its list. A change that asks
 *    at once moves the revision, and its report is posted once.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client decides authored messages of a worker. The case observes the builds it requests, the delays it starts and the messages it posts.
 * @evidence contracts/testing.md#independent-expectations The delays are those the watch already has for a rewritten file. Every time lies an authored distance from the build around it.
 * @evidence contracts/testing.md#distinguishing-cases The same change stands inside a build, one clock tick and a minute outside it, in builds that follow each other and in others, with and without a time, and with and without a move of the revision.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The worker and the timers are supplied, so no thread or clock is waited for.
 */
export async function test_watch_leaves_an_input_that_builds_change_to_a_later_build(): Promise<void> {
  const failures = new TestFailureLedger();
  const input = { kind: "config", path: "descriptor.json" } as const;

  failures.row("builds in a row", () => {
    const watch = open();
    watch.client.beginBuild();
    watch.during(input);
    watch.during(input);
    assert.deepEqual(watch.requested.splice(0), [input, input]);
    assert.deepEqual(watch.delays(), []);
    for (const delay of [1_000, 2_000, 4_000]) {
      watch.client.endBuild();
      watch.client.beginBuild();
      watch.during(input);
      watch.during(input);
      assert.deepEqual(watch.requested, [], `${delay}: asks at once`);
      assert.deepEqual(watch.delays(), [delay]);
      watch.elapse();
      assert.deepEqual(watch.requested.splice(0), [input]);
    }
  });

  for (const [name, times, asks] of [
    ["during the build", () => [Date.now()], 0],
    ["without a time", () => [], 1],
    ["before the build", () => [Date.now() - 60_000], 1],
    // A Windows clock can be read one tick behind the time of a written file.
    ["a tick after the build", () => [Date.now() + 15], 0],
    ["after the build", () => [Date.now() + 60_000], 1],
    ["a clock behind", () => [Date.now() - 60_000, Date.now()], 0],
  ] satisfies [string, () => number[], number][])
    failures.row(name, () => {
      const watch = open();
      watch.client.beginBuild();
      watch.during(input);
      watch.client.endBuild();
      watch.client.beginBuild();
      const [changedAt, seenAt] = times();
      watch.client.endBuild();
      watch.requested.length = 0;
      watch.tell(input, { changedAt, seenAt });
      assert.equal(watch.requested.length, asks);
      assert.equal(watch.delays().length, 1 - asks);
    });

  failures.row("a build between that changes nothing", () => {
    const watch = open();
    for (const changes of [true, false, true, false, true]) {
      watch.client.beginBuild();
      if (changes) watch.during(input);
      watch.client.endBuild();
      assert.equal(watch.requested.splice(0).length, changes ? 1 : 0);
    }
    assert.deepEqual(watch.delays(), []);
  });

  failures.row("a new Program", () => {
    const watch = open();
    const file = { kind: "project", path: "package.json" } as const;
    watch.client.beginBuild();
    watch.during(file);
    watch.client.endBuild();
    watch.client.beginBuild();
    watch.requested.length = 0;
    watch.during({ ...file, invalidate: true });
    watch.during(file);
    const source = { kind: "compiler", path: file.path } as const;
    watch.tell(source);
    assert.deepEqual(watch.requested.splice(0), [source]);
    assert.deepEqual(watch.delays(), [1_000]);
    watch.elapse();
    assert.deepEqual(watch.requested, [{ ...file, invalidate: true }]);
  });

  await failures.rowAsync("the report of the build", async () => {
    const watch = open();
    const { client, posted } = watch;
    client.beginBuild();
    watch.during(input, 1);
    client.endBuild();
    assert.equal(client.membershipRevision, 1, "it asked at once");

    const revision = client.beginBuild();
    assert.equal(revision, 1);
    watch.during(input, 2);
    assert.equal(client.membershipRevision, revision, "no build follows");
    const changedAt = Date.now();
    client.endBuild();
    const files = ["main.ts"];
    const told = client.refresh(true, files, revision);
    // The worker had told of this change before the report reached it.
    watch.tell(input, { changedAt, membershipRevision: 3 });
    watch.accept();
    await turn();
    watch.accept();
    await told;
    assert.deepEqual(posted.splice(0).map(framed), [
      [2, files],
      [3, "unchanged"],
    ]);

    watch.tell(input, { membershipRevision: 4 });
    assert.equal(client.membershipRevision, revision + 1);
    const superseded = client.refresh(true, files, revision);
    watch.accept();
    await superseded;
    assert.deepEqual(posted.splice(0).map(framed), [[3, "unchanged"]]);
  });
  failures.throwIfFailed("an input that builds change is not left to later");
}

/** The revision and the list of a posted report. */
function framed(request: WatchTopologyWorkerProtocol.Request): unknown[] {
  assert.ok(request.method === "refresh");
  return [request.expectedMembershipRevision, request.programFiles];
}

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A client whose worker and timers belong to the case. */
function open() {
  const posted: WatchTopologyWorkerProtocol.Request[] = [];
  const worker = Object.assign(new EventEmitter(), {
    postMessage: (request: WatchTopologyWorkerProtocol.Request): void =>
      void posted.push(request),
    terminate: async (): Promise<void> => undefined,
  });
  const requested: WatchInputChange[] = [];
  const waits: { milliseconds: number; start: () => void }[] = [];
  const client = new AsyncWatchTopology(
    { cwd: process.cwd(), files: [], tsconfig: "tsconfig.json" },
    {
      onError: (_location, error) => {
        throw error;
      },
      onFailure: (error) => {
        throw error;
      },
      onInputChange: (change) => requested.push(change),
      onTopologyChange: () => assert.fail("no topology changed"),
    },
    () => worker,
    (start, milliseconds) => {
      const wait = { milliseconds, start };
      waits.push(wait);
      return () => {
        const index = waits.indexOf(wait);
        if (index !== -1) waits.splice(index, 1);
      };
    },
  );
  let latest = 0;
  /** Have the worker tell of a change, with the times it knows. */
  const tell = (
    change: WatchInputChange,
    told: {
      changedAt?: number;
      membershipRevision?: number;
      seenAt?: number;
    } = {},
  ): void => {
    latest = told.membershipRevision ?? latest;
    worker.emit("message", {
      ...told,
      change,
      event: "input",
      membershipRevision: latest,
    } satisfies WatchTopologyWorkerProtocol.Reply);
  };
  return {
    /** Answer the last request with success. */
    accept: (): void => {
      worker.emit("message", {
        id: posted.at(-1)!.id,
        ok: true,
      } satisfies WatchTopologyWorkerProtocol.Reply);
    },
    client,
    delays: () => waits.map(({ milliseconds }) => milliseconds),
    /** Tell of a change made now, while a build runs. */
    during: (change: WatchInputChange, membershipRevision?: number): void =>
      tell(change, { changedAt: Date.now(), membershipRevision }),
    /** Let the one request that waits be made. */
    elapse: (): void => {
      const [wait, ...others] = waits.splice(0);
      assert.equal(others.length, 0);
      wait!.start();
    },
    posted,
    requested,
    tell,
  };
}
