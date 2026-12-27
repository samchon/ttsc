import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { workerModuleUrl } from "../../../../../packages/ttsc/src/internal/workerModuleUrl";
import type { DependencyBuildLockFence } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildLockFence";
import { inspectDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/inspectDependencyBuildLock";
import { reclaimDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/reclaimDependencyBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";
import type {
  IRuntimeBuildJob,
  IRuntimeBuildReport,
} from "../../internal/runtime-build-producer";

/**
 * Verifies concurrent runs of one runtime build request compile it once.
 *
 * Each run calls the production store on its own thread, with its build and its
 * publication held open by gate files. A run that misses while another produces
 * the request must wait for that build to be stored or parked, then reuse it
 * instead of compiling. Leave the build gate of a reader open so that an
 * unexpected build reports its own bytes instead of waiting for the test.
 *
 * 1. A deferring producer holds its build and then its publication open while a
 *    second run misses; the second run must reuse the stored record.
 * 2. A producer whose launcher parks its builds publishes at once when a run is
 *    waiting, and only then; alone it leaves a park request and no record.
 * 3. A run that adopted a parked build holds the request until it stored it again;
 *    a run that misses meanwhile reuses that record.
 * 4. Two runs wait for a producer whose build fails, as a project with a type
 *    error does; both must then build at once rather than one waiting for the
 *    other, so N concurrent runs cost two builds of time, not N. A park-in
 *    producer whose build is over the store's byte limit while a run waits must
 *    still leave its build to the launcher, and the waiter builds.
 * 5. Take the lock from a producer that builds, as a waiter in another container
 *    does after two minutes, and let a second run build as well. Whichever ends
 *    last, both must serve their own build, only the second may free its lock,
 *    and a later run must reuse a whole record (samchon/ttsc#2896).
 *
 * No run of any scenario may start a thread: one that renewed the lock during a
 * compile took about 14 MiB of every run (samchon/ttsc#2896).
 *
 * @evidence contracts/testing.md#behavioral-verification Threads that load the store separately drive RuntimeBuildCache.run against one directory; each reports whether its build ran, which run's bytes it served and how many threads Node saw it start, and the store's files show whether a record or a park request was written.
 * @evidence contracts/testing.md#independent-expectations Gates decide which run builds first and when it publishes, so "one build, the waiter serves the producer's bytes" follows from the scenario, not from the admission code.
 * @evidence contracts/testing.md#distinguishing-cases A deferred publication, a park-in producer with and without a waiter, an oversized one with a waiter, an adoption of a parked build and a failed producer each take a different admission path; a waiter that built would report its own bytes, and a waiter that waited behind another would never reach its build while both are held open. A producer that lost its lock ends before and after its successor.
 * @evidence contracts/testing.md#execution-ownership Three threads serve every scenario in turn and start no process; every gate is opened before they are ended.
 */
export async function test_runtimebuildcache_admits_one_producer_per_request(): Promise<void> {
  const actor = workerModuleUrl(
    fileURLToPath(
      new URL("../../internal/runtime-build-producer.ts", import.meta.url),
    ),
  );
  const workers = new Map(
    ["a", "b", "c"].map((role) => {
      const worker = new Worker(actor);
      const ended = new AbortController();
      worker.once("error", (error) => ended.abort(error));
      worker.once("exit", (code) =>
        ended.abort(new Error(`worker ${role} exited with code ${code}`)),
      );
      return [role, { worker, signal: ended.signal }] as const;
    }),
  );
  const failures: Error[] = [];
  const scenario = async (
    name: string,
    body: (context: IContext) => Promise<void>,
  ): Promise<void> => {
    const root = TestProject.tmpdir("ttsx-admission-");
    const store = path.join(root, "store");
    const reports: Promise<IRuntimeBuildReport>[] = [];
    const failed = new AbortController();
    const locked = (...names: string[]): string | undefined => {
      const lock = fs.existsSync(store)
        ? fs.readdirSync(store).find((entry) => entry.endsWith(".lock"))
        : undefined;
      return lock === undefined ? undefined : path.join(store, lock, ...names);
    };
    const has = (name: string): boolean => fs.existsSync(path.join(root, name));
    const open = (...gates: string[]): void => {
      for (const gate of gates) fs.writeFileSync(path.join(root, gate), "");
    };
    const context: IContext = {
      start: (role, mode, options = {}) => {
        // The seed ends before any other run starts.
        const { worker, signal } = workers.get(role === "seed" ? "c" : role)!;
        const report = once(worker, "message", { signal }).then(
          ([message]): IRuntimeBuildReport => {
            if (message instanceof Error) throw message;
            return message;
          },
        );
        report.catch((error) => failed.abort(error));
        reports.push(report);
        const job: IRuntimeBuildJob = {
          root,
          role,
          mode,
          fail: options.fail === true,
          maxBytes: options.maxBytes,
        };
        worker.postMessage(job);
        return report;
      },
      has,
      open,
      wait: (predicate, label) =>
        waitFor(predicate, label, { signal: failed.signal, turns: 300 }),
      held: () => {
        const current = locked("current");
        return current !== undefined && fs.existsSync(current);
      },
      holder: () => {
        const seen = inspectDependencyBuildLock(locked()!, Date.now());
        return seen.state === "active" ? seen.fence : undefined;
      },
      take: () =>
        assert.equal(
          reclaimDependencyBuildLock(locked()!, context.holder()!),
          true,
        ),
      waiting: (count = 1) => {
        const waiters = locked("current", "waiters");
        if (waiters === undefined) return false;
        try {
          return fs.readdirSync(waiters).length >= count;
        } catch {
          return false;
        }
      },
      records: () =>
        fs
          .readdirSync(store)
          .filter(
            (entry) =>
              entry.endsWith(".json") && !entry.endsWith(".moved.json"),
          ).length,
      requests: (role) =>
        fs.readdirSync(path.join(root, role)).filter((name) => name !== "emit")
          .length,
    };
    try {
      await body(context);
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    } finally {
      for (const role of ["a", "b", "c", "seed"])
        open(`${role}-finish`, `${role}-publish`);
      await Promise.allSettled(reports);
    }
  };
  const built = (role: string): IRuntimeBuildReport => ({
    built: true,
    text: `built by ${role}`,
    status: 0,
    threads: 0,
  });
  const reused = (role: string): IRuntimeBuildReport => ({
    ...built(role),
    built: false,
  });

  try {
    await scenario(
      "a deferred producer serves a run that missed",
      async (c) => {
        const a = c.start("a", "defer");
        await c.wait(() => c.has("a-building"), "a");
        const b = c.start("b", "defer");
        await c.wait(c.waiting, "b to wait");
        c.open("a-finish");
        // The build is done but not stored yet: a release would have removed the
        // generation that records b as its waiter.
        await c.wait(() => c.has("a-returned"), "a's build to return");
        assert.equal(c.waiting(), true, "b keeps waiting for the publication");
        assert.equal(c.has("b-returned"), false);
        c.open("a-publish", "b-finish", "b-publish");
        assert.deepEqual(await a, built("a"));
        assert.deepEqual(await b, reused("a"));
        assert.equal(c.has("b-building"), false);
      },
    );

    await scenario("a park-in producer publishes for a waiter", async (c) => {
      const a = c.start("a", "parkIn");
      await c.wait(() => c.has("a-building"), "a");
      const b = c.start("b", "parkIn");
      await c.wait(c.waiting, "b to wait");
      c.open("a-finish", "b-finish");
      assert.deepEqual(await a, built("a"));
      assert.deepEqual(await b, reused("a"));
      assert.equal(c.records(), 1, "published at once");
    });

    await scenario(
      "a park-in producer alone leaves its build to the launcher",
      async (c) => {
        c.open("a-finish");
        assert.deepEqual(await c.start("a", "parkIn"), built("a"));
        assert.equal(c.records(), 0, "nobody waited, so nothing published");
        assert.notEqual(c.requests("a"), 0, "a park request for the launcher");
      },
    );

    await scenario(
      "an adopter holds the request until it is stored",
      async (c) => {
        c.open("seed-finish");
        assert.deepEqual(await c.start("seed", "park"), built("seed"));
        c.open("a-finish", "b-finish");
        const a = c.start("a", "defer");
        // The adopter takes the request when it adopts the parked build.
        await c.wait(c.held, "a to adopt");
        const b = c.start("b", "defer");
        await c.wait(c.waiting, "b to wait");
        c.open("a-publish", "b-publish");
        assert.deepEqual(await a, reused("seed"));
        assert.deepEqual(await b, reused("seed"));
        assert.equal(c.has("a-building"), false);
      },
    );

    await scenario(
      "runs that waited for a failed build build together",
      async (c) => {
        const a = c.start("a", "defer", { fail: true });
        await c.wait(() => c.has("a-building"), "a");
        const waiters = [c.start("b", "defer"), c.start("c", "defer")];
        await c.wait(() => c.waiting(2), "b and c to wait");
        c.open("a-finish", "a-publish");
        // Neither build may finish yet, so one of them waiting for the other
        // would never start building.
        await c.wait(
          () => c.has("b-building") && c.has("c-building"),
          "b and c to build at once",
        );
        c.open("b-finish", "b-publish", "c-finish", "c-publish");
        assert.deepEqual(await a, { ...built("a"), text: "", status: 1 });
        assert.deepEqual(await Promise.all(waiters), [built("b"), built("c")]);
      },
    );

    await scenario(
      "an oversized park-in producer leaves its build to the launcher for a waiter",
      async (c) => {
        const a = c.start("a", "parkIn", { maxBytes: 4 });
        await c.wait(() => c.has("a-building"), "a");
        const b = c.start("b", "parkIn", { maxBytes: 4 });
        await c.wait(c.waiting, "b to wait");
        c.open("a-finish", "b-finish");
        assert.deepEqual(await a, built("a"));
        assert.deepEqual(await b, built("b"));
        assert.equal(c.records(), 0, "neither build fits the store");
        assert.notEqual(c.requests("a"), 0, "a park request for the launcher");
      },
    );

    for (const [first, last] of [
      ["a", "b"],
      ["b", "a"],
    ] as const)
      await scenario(
        `a producer lost its lock, and ${last} ends last`,
        async (c) => {
          const a = c.start("a", "defer");
          await c.wait(() => c.has("a-building"), "a");
          c.take();
          const b = c.start("b", "defer");
          await c.wait(() => c.has("b-building"), "b to build as well");
          const successor = c.holder();
          assert.ok(successor);
          const runs = { a, b };
          c.open(`${first}-finish`, `${first}-publish`);
          assert.deepEqual(await runs[first], built(first));
          assert.deepEqual(
            c.holder(),
            first === "a" ? successor : undefined,
            "only b frees the lock b holds",
          );
          c.open(`${last}-finish`, `${last}-publish`);
          assert.deepEqual(await runs[last], built(last));
          assert.equal(c.holder(), undefined);
          c.open("c-finish", "c-publish");
          assert.deepEqual(await c.start("c", "defer"), reused(last));
        },
      );
  } finally {
    await Promise.all(
      [...workers.values()].map(({ worker }) => worker.terminate()),
    );
  }
  if (failures.length !== 0)
    throw new AggregateError(failures, "runtime build admission failed");
}

interface IContext {
  start(
    role: string,
    mode: IRuntimeBuildJob["mode"],
    options?: { fail?: boolean; maxBytes?: number },
  ): Promise<IRuntimeBuildReport>;
  open(...gates: string[]): void;
  has(name: string): boolean;
  wait(predicate: () => boolean, label: string): Promise<void>;
  held(): boolean;
  /** The fence of the generation that holds the request. */
  holder(): DependencyBuildLockFence | undefined;
  /** Take the lock from its live holder. */
  take(): void;
  waiting(count?: number): boolean;
  records(): number;
  requests(role: string): number;
}
