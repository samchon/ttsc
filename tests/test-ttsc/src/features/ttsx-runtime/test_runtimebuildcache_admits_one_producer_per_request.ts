import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies concurrent runs of one runtime build request compile it once.
 *
 * Each run is a real process calling the production store on a shared store
 * directory, with its build and its publication held open by gate files. A run
 * that misses while another produces the request must wait for that build to be
 * stored or parked, then reuse it instead of compiling.
 *
 * 1. A deferring producer holds its build and then its publication open while a
 *    second run misses; the second run must reuse the stored record.
 * 2. A producer whose launcher parks its builds publishes at once when a run is
 *    waiting, and only then; alone it leaves a park request and no record.
 * 3. A run that adopted a parked build holds the request until it stored it again;
 *    a run that misses meanwhile reuses that record.
 * 4. Two runs wait for a producer whose build fails, as a project with a type
 *    error does; both must then build at once rather than one waiting for the
 *    other, so N concurrent runs cost two builds of time, not N.
 * 5. A park-in producer whose build is over the store's byte limit while a run
 *    waits must still leave its build to the launcher, and the waiter builds.
 *
 * @evidence contracts/testing.md#behavioral-verification Real processes drive RuntimeBuildCache.run against one store; each reports whether its build ran and which run's bytes it served, and the store's files show whether a record or a park request was written.
 * @evidence contracts/testing.md#independent-expectations Gates decide which run builds first and when it publishes, so "one build, the waiter serves the producer's bytes" follows from the scenario, not from the admission code.
 * @evidence contracts/testing.md#distinguishing-cases A deferred publication, a park-in producer with and without a waiter, an oversized one with a waiter, an adoption of a parked build and a failed producer each take a different admission path; a waiter that built would report its own bytes, and a waiter that waited behind another would never reach its build while both are held open.
 * @evidence contracts/testing.md#execution-ownership The unit loader runs production TypeScript in each child; every gate is opened in finally so no child is left waiting, and the private root is removed once all children closed.
 */
export async function test_runtimebuildcache_admits_one_producer_per_request(): Promise<void> {
  const loader = new URL(
    "../../../../../config/register-unit-loader.mjs",
    import.meta.url,
  ).href;
  const cacheModule = fileURLToPath(
    new URL(
      "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache.ts",
      import.meta.url,
    ),
  );
  const producer = fileURLToPath(
    new URL(
      "../../../fixtures/runtime-build-admission/producer.cjs",
      import.meta.url,
    ),
  );
  const failures: Error[] = [];
  const scenario = async (
    name: string,
    body: (context: Context) => Promise<void>,
  ): Promise<void> => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-admission-"));
    const children: Promise<Outcome>[] = [];
    const gates = new Set<string>();
    const context: Context = {
      root,
      start: (role, mode, fail, maxBytes) => {
        const child = new Promise<Outcome>((resolve, reject) => {
          const spawned = childProcess.spawn(
            process.execPath,
            ["--import", loader, producer],
            {
              env: {
                ...process.env,
                CACHE_MODULE: cacheModule,
                ROOT: root,
                ROLE: role,
                MODE: mode,
                ...(fail === true ? { FAIL: "1" } : {}),
                ...(maxBytes === undefined
                  ? {}
                  : { MAX_BYTES: String(maxBytes) }),
              },
              stdio: ["ignore", "pipe", "pipe"],
              timeout: 120_000,
              windowsHide: true,
            },
          );
          let stderr = "";
          spawned.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
          });
          spawned.once("error", reject);
          spawned.once("close", (status) => resolve({ status, stderr }));
        });
        void child.catch(() => undefined);
        children.push(child);
        return child;
      },
      open: (gate) => {
        gates.add(gate);
        fs.writeFileSync(path.join(root, gate), "open\n");
      },
      wait: async (predicate, label) => {
        const deadline = Date.now() + 60_000;
        while (!predicate()) {
          assert.ok(Date.now() <= deadline, `timed out waiting for ${label}`);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      },
      result: (role) =>
        JSON.parse(
          fs.readFileSync(path.join(root, `${role}-result`), "utf8"),
        ) as RunResult,
      held: () => {
        const store = path.join(root, "store");
        const lock = fs.existsSync(store)
          ? fs.readdirSync(store).find((entry) => entry.endsWith(".lock"))
          : undefined;
        return (
          lock !== undefined && fs.existsSync(path.join(store, lock, "current"))
        );
      },
      waiting: (count = 1) => {
        const store = path.join(root, "store");
        const lock = fs.existsSync(store)
          ? fs.readdirSync(store).find((entry) => entry.endsWith(".lock"))
          : undefined;
        if (lock === undefined) return false;
        try {
          return (
            fs.readdirSync(path.join(store, lock, "current", "waiters"))
              .length >= count
          );
        } catch {
          return false;
        }
      },
      records: () => {
        const store = path.join(root, "store");
        return fs.existsSync(store)
          ? fs
              .readdirSync(store)
              .filter(
                (entry) =>
                  entry.endsWith(".json") && !entry.endsWith(".moved.json"),
              )
          : [];
      },
    };
    let settled = false;
    try {
      await body(context);
      const outcomes = await Promise.all(children);
      settled = true;
      for (const outcome of outcomes)
        assert.equal(outcome.status, 0, outcome.stderr);
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    } finally {
      for (const role of ["a", "b", "c", "seed"])
        for (const gate of ["finish", "publish"]) {
          const file = path.join(root, `${role}-${gate}`);
          if (!fs.existsSync(file)) fs.writeFileSync(file, "open\n");
        }
      if (!settled) await Promise.allSettled(children);
      fs.rmSync(root, { recursive: true, force: true });
    }
  };

  await scenario("a deferred producer serves a run that missed", async (c) => {
    c.start("a", "defer");
    await c.wait(() => fs.existsSync(path.join(c.root, "a-building")), "a");
    c.start("b", "defer");
    await c.wait(c.waiting, "b to wait");
    c.open("a-finish");
    // The build is done but not stored yet: a release would have removed the
    // generation that records b as its waiter.
    await c.wait(
      () => fs.existsSync(path.join(c.root, "a-returned")),
      "a's build to return",
    );
    assert.equal(c.waiting(), true, "b keeps waiting for the publication");
    assert.equal(fs.existsSync(path.join(c.root, "b-returned")), false);
    c.open("a-publish");
    c.open("b-publish");
    await c.wait(() => fs.existsSync(path.join(c.root, "b-result")), "b");
    await c.wait(() => fs.existsSync(path.join(c.root, "a-result")), "a");
    assert.deepEqual(c.result("a"), {
      built: true,
      text: "built by a",
      status: 0,
    });
    assert.deepEqual(c.result("b"), {
      built: false,
      text: "built by a",
      status: 0,
    });
    assert.equal(fs.existsSync(path.join(c.root, "b-building")), false);
  });

  await scenario("a park-in producer publishes for a waiter", async (c) => {
    c.start("a", "parkIn");
    await c.wait(() => fs.existsSync(path.join(c.root, "a-building")), "a");
    c.start("b", "parkIn");
    await c.wait(c.waiting, "b to wait");
    c.open("a-finish");
    await c.wait(() => fs.existsSync(path.join(c.root, "b-result")), "b");
    await c.wait(() => fs.existsSync(path.join(c.root, "a-result")), "a");
    assert.equal(c.result("a").built, true);
    assert.deepEqual(c.result("b"), {
      built: false,
      text: "built by a",
      status: 0,
    });
    assert.equal(c.records().length, 1, "published at once");
  });

  await scenario(
    "a park-in producer alone leaves its build to the launcher",
    async (c) => {
      c.start("a", "parkIn");
      c.open("a-finish");
      await c.wait(() => fs.existsSync(path.join(c.root, "a-result")), "a");
      assert.equal(c.result("a").built, true);
      assert.deepEqual(c.records(), [], "nobody waited, so nothing published");
      assert.notEqual(
        fs.readdirSync(path.join(c.root, "a")).filter((name) => name !== "emit")
          .length,
        0,
        "a park request for the launcher",
      );
    },
  );

  await scenario(
    "an adopter holds the request until it is stored",
    async (c) => {
      c.open("seed-finish");
      await c.start("seed", "park");
      assert.equal(c.result("seed").built, true);
      c.start("a", "defer");
      // The adopter takes the request when it adopts the parked build.
      await c.wait(c.held, "a to adopt");
      c.start("b", "defer");
      await c.wait(c.waiting, "b to wait");
      c.open("a-publish");
      c.open("b-publish");
      await c.wait(() => fs.existsSync(path.join(c.root, "b-result")), "b");
      await c.wait(() => fs.existsSync(path.join(c.root, "a-result")), "a");
      assert.equal(fs.existsSync(path.join(c.root, "a-building")), false);
      assert.deepEqual(c.result("a"), {
        built: false,
        text: "built by seed",
        status: 0,
      });
      assert.deepEqual(c.result("b"), {
        built: false,
        text: "built by seed",
        status: 0,
      });
    },
  );

  await scenario(
    "runs that waited for a failed build build together",
    async (c) => {
      c.start("a", "defer", true);
      await c.wait(() => fs.existsSync(path.join(c.root, "a-building")), "a");
      c.start("b", "defer");
      c.start("c", "defer");
      await c.wait(() => c.waiting(2), "b and c to wait");
      c.open("a-finish");
      // Neither build may finish yet, so one of them waiting for the other
      // would never start building.
      await c.wait(
        () =>
          fs.existsSync(path.join(c.root, "b-building")) &&
          fs.existsSync(path.join(c.root, "c-building")),
        "b and c to build at once",
      );
      for (const gate of ["b-finish", "b-publish", "c-finish", "c-publish"])
        c.open(gate);
      for (const role of ["a", "b", "c"])
        await c.wait(
          () => fs.existsSync(path.join(c.root, `${role}-result`)),
          role,
        );
      assert.deepEqual(c.result("a"), { built: true, text: "", status: 1 });
      assert.deepEqual(c.result("b"), {
        built: true,
        text: "built by b",
        status: 0,
      });
      assert.deepEqual(c.result("c"), {
        built: true,
        text: "built by c",
        status: 0,
      });
    },
  );

  await scenario(
    "an oversized park-in producer leaves its build to the launcher for a waiter",
    async (c) => {
      c.start("a", "parkIn", false, 4);
      await c.wait(() => fs.existsSync(path.join(c.root, "a-building")), "a");
      c.start("b", "parkIn", false, 4);
      await c.wait(c.waiting, "b to wait");
      c.open("a-finish");
      c.open("b-finish");
      for (const role of ["a", "b"])
        await c.wait(
          () => fs.existsSync(path.join(c.root, `${role}-result`)),
          role,
        );
      assert.equal(c.result("a").built, true);
      assert.deepEqual(c.result("b"), {
        built: true,
        text: "built by b",
        status: 0,
      });
      assert.deepEqual(c.records(), [], "neither build fits the store");
      assert.notEqual(
        fs.readdirSync(path.join(c.root, "a")).filter((name) => name !== "emit")
          .length,
        0,
        "a park request for the launcher",
      );
    },
  );

  if (failures.length !== 0)
    throw new AggregateError(failures, "runtime build admission failed");
}

interface Outcome {
  status: number | null;
  stderr: string;
}

interface RunResult {
  built: boolean;
  text: string;
  status: number;
}

interface Context {
  root: string;
  start(
    role: string,
    mode: "defer" | "park" | "parkIn",
    fail?: boolean,
    maxBytes?: number,
  ): Promise<Outcome>;
  open(gate: string): void;
  wait(predicate: () => boolean, label: string): Promise<void>;
  result(role: string): RunResult;
  held(): boolean;
  waiting(count?: number): boolean;
  records(): string[];
}
