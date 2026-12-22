import assert from "node:assert/strict";

import { createFarmRecordUpdates } from "../../../../../packages/unplugin/src/core/farm/createFarmRecordUpdates";
import { unplugin } from "../../../../../packages/unplugin/src/core/unplugin";
import { createScriptedTimers } from "../../internal/createScriptedTimers";

/**
 * Verifies the adapter asks Farm to update a moved record's dependents the way
 * Farm's own watcher would for a changed path, in each mode and in both majors
 * (samchon/ttsc#1942).
 *
 * Farm's watcher ignores the record below `node_modules`, so the adapter makes
 * the request itself. A dev server updates through its HMR engine, which also
 * sends the result to the page; `farm watch` updates through the compiler and
 * writes the resources. Farm 2 names an update by `{ path, type }`, Farm 1 by
 * the path, and only Farm 2's compiler has `waitForCompileFinish`. Farm 1 hands
 * its dev server only to `configureDevServer`, which Farm 2's strict plugin
 * schema refuses, so the compiler hook adds it to the plugin only for a Farm 1
 * compiler.
 *
 * 1. With a Farm 2 compiler and dev server, and with a Farm 1 pair, each handed
 *    over the way that major hands them, assert one HMR request each, in that
 *    major's shape, and no direct compiler update.
 * 2. Without a dev server, assert each major's compiler update with the arguments
 *    its own `farm watch` loop passes, then the resource write.
 * 3. Assert nothing is requested before Farm hands over a compiler, from a dev
 *    server without HMR, or for a record the compiler holds no module for.
 * 4. Fail an update in each way and assert Farm's logger reports it, as Farm's
 *    loop does, and that the next move is requested again. Replace the compiler
 *    while a request waits, and assert only the new one is asked.
 * 5. Request three files while the compiler compiles, one of them twice, and
 *    assert nothing reaches Farm until it is idle, and then one request without
 *    the file that compile answered, for Farm 1's recheck and Farm 2's
 *    readiness promise alike.
 * 6. Assert the factory's Farm plugin carries no `configureDevServer` before a
 *    compiler arrives, gains it from a Farm 1 compiler, and never from a Farm 2
 *    one.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives createFarmRecordUpdates with recording Farm compiler and server doubles shaped like Farm 1.7.11's and 2.0.1's public APIs, and reads the factory's Farm hooks from unplugin.raw.
 * @evidence contracts/testing.md#independent-expectations The expected calls are the ones Farm's own watchers make for a changed path, read from Farm 1.7.11's and 2.0.1's published sources; the absent key is the one Farm 2's strict plugin schema refuses.
 * @evidence contracts/testing.md#distinguishing-cases Both majors in both modes, a server without HMR, a compiler that holds no module for the record, no compiler yet, a rejected, thrown or bare-string update failure, a failed wait, a replaced compiler, a compiler still compiling with repeated moves, and the server hook a plugin gains from each major's compiler.
 * @evidence contracts/testing.md#execution-ownership A source unit with in-memory doubles; it awaits each request's settled work before asserting, and no Farm host runs.
 */
export async function test_farm_record_updates_request_what_farm_watcher_would(): Promise<void> {
  const record =
    "D:\\app\\node_modules\\.cache\\ttsc\\unplugin\\records\\a.json";
  const settle = async () => {
    for (let turn = 0; turn < 4; turn += 1)
      await new Promise((resolve) => setImmediate(resolve));
  };
  const farm = (
    major: 1 | 2,
    options: { holds?: boolean; fail?: true } = {},
  ) => {
    const calls: unknown[][] = [];
    const logged: unknown[][] = [];
    const compiler = {
      compiling: false,
      hasModule: (file: string) => {
        calls.push(["hasModule", file]);
        return options.holds !== false;
      },
      update: (...args: unknown[]) => {
        calls.push(["update", ...args]);
        return options.fail === true
          ? Promise.reject(new Error("type error in main.ts"))
          : Promise.resolve({});
      },
      writeResourcesToDisk: () => {
        calls.push(["writeResourcesToDisk"]);
      },
      ...(major === 2
        ? {
            waitForCompileFinish: async () => undefined,
            config: {
              logger: {
                error: (...args: unknown[]) => {
                  logged.push(args);
                },
              },
            },
          }
        : {}),
    };
    const server = {
      hmrEngine: {
        hmrUpdate: (...args: unknown[]) => {
          calls.push(["hmrUpdate", ...args]);
          return Promise.resolve();
        },
      },
    };
    return { calls, compiler, logged, server };
  };

  // 1. A dev server updates through its HMR engine, in each major's shape.
  for (const [major, item] of [
    [2, { path: record, type: "updated" }],
    [1, record],
  ] as const) {
    const host = farm(major);
    const updates = createFarmRecordUpdates();
    const plugin: Record<string, unknown> = { ...updates.hooks };
    updates.hooks.configureCompiler.call(plugin, host.compiler);
    if (major === 2) updates.hooks.configureServer(host.server);
    else (plugin.configureDevServer as (server: unknown) => void)(host.server);
    updates.request(record);
    await settle();
    assert.deepEqual(
      host.calls,
      [["hmrUpdate", [item]]],
      `Farm ${major} server`,
    );
    updates.request(record, () => false);
    await settle();
    assert.equal(host.calls.length, 1, "a file already answered asks nothing");
  }

  // 2. `farm watch` updates through the compiler, as its own loop does.
  for (const [major, update] of [
    [2, ["update", [{ path: record, type: "updated" }], true, false, false]],
    [1, ["update", [record], true]],
  ] as const) {
    const host = farm(major);
    const updates = createFarmRecordUpdates();
    updates.hooks.configureCompiler.call({}, host.compiler);
    updates.request(record);
    await settle();
    assert.deepEqual(
      host.calls,
      [["hasModule", record], update, ["writeResourcesToDisk"]],
      `Farm ${major} watch`,
    );
  }

  // 3. Nothing to ask: no compiler yet, no HMR, or no module watches it.
  const early = farm(2);
  const before = createFarmRecordUpdates();
  before.request(record);
  before.hooks.configureServer(early.server);
  before.request(record);
  await settle();
  assert.deepEqual(early.calls, [], "no compiler yet");
  const noHmr = farm(2);
  const withoutHmr = createFarmRecordUpdates();
  withoutHmr.hooks.configureCompiler.call({}, noHmr.compiler);
  withoutHmr.hooks.configureServer({});
  withoutHmr.request(record);
  await settle();
  assert.deepEqual(noHmr.calls, [], "a dev server without HMR updates nothing");
  const unheld = farm(1, { holds: false });
  const notHeld = createFarmRecordUpdates();
  notHeld.hooks.configureCompiler.call({}, unheld.compiler);
  notHeld.request(record);
  await settle();
  assert.deepEqual(
    unheld.calls,
    [["hasModule", record]],
    "no module watches it",
  );

  // 4. A failed update is reported through Farm's logger.
  const failing = farm(2, { fail: true });
  const failed = createFarmRecordUpdates();
  failed.hooks.configureCompiler.call({}, failing.compiler);
  failed.request(record);
  await settle();
  await settle();
  assert.equal(failing.logged.length, 1);
  assert.match(
    String(failing.logged[0]![0]),
    /Farm update error: type error in main\.ts/,
  );
  assert.deepEqual(failing.logged[0]![1], { exit: false });

  // A failure may also be thrown, be no `Error`, or end the wait. None of them
  // holds the record, so its next move is requested again.
  for (const [message, members] of [
    [
      "update refused",
      {
        update: () => {
          throw new Error("update refused");
        },
      },
    ],
    ["a bare string", { update: () => Promise.reject("a bare string") }],
    [
      "compile aborted",
      {
        compiling: true,
        waitForCompileFinish: () =>
          Promise.reject(new Error("compile aborted")),
      },
    ],
  ] as const) {
    const host = farm(2);
    const updates = createFarmRecordUpdates();
    updates.hooks.configureCompiler.call({}, { ...host.compiler, ...members });
    for (const reports of [1, 2]) {
      updates.request(record);
      await settle();
      assert.equal(host.logged.length, reports, message);
    }
    assert.equal(
      host.logged[0]![0],
      `@ttsc/unplugin: Farm update error: ${message}`,
    );
  }

  // A compiler Farm replaced while a request waited is not asked.
  const replaced = farm(2);
  const current = farm(2);
  const replacing = createFarmRecordUpdates();
  replacing.hooks.configureCompiler.call({}, replaced.compiler);
  replacing.request(record);
  replacing.hooks.configureCompiler.call({}, current.compiler);
  await settle();
  assert.deepEqual(replaced.calls, []);
  assert.equal(current.calls.length, 3, "the current compiler is asked");

  // 5. A request waits for an idle compiler, and moves made meanwhile are one.
  for (const major of [1, 2] as const) {
    const host = farm(major);
    let finish: () => void = () => undefined;
    const busy = { ...host.compiler, compiling: true };
    if (major === 2)
      (
        busy as { waitForCompileFinish: () => Promise<void> }
      ).waitForCompileFinish = () =>
        new Promise<void>((resolve) => {
          finish = () => {
            busy.compiling = false;
            resolve();
          };
        });
    // Farm 1's recheck runs on a clock this case moves.
    const timers = createScriptedTimers();
    const updates = createFarmRecordUpdates(timers.later);
    const recheck = async () => {
      timers.advance(10);
      await settle();
    };
    updates.hooks.configureCompiler.call({}, busy);
    const [other, answered] = ["b", "c"].map((name) =>
      record.replace("a.json", `${name}.signal`),
    );
    let owed = true;
    updates.request(record);
    updates.request(answered!, () => owed);
    updates.request(other!);
    updates.request(record);
    await settle();
    for (let look = 0; look < 3; ++look) await recheck();
    assert.equal(host.calls.length, 0, `Farm ${major} waits while it compiles`);
    // The compile it waited for ran the modules of one file.
    owed = false;
    if (major === 2) finish();
    else busy.compiling = false;
    await recheck();
    const asked = host.calls.filter(([name]) => name === "update");
    assert.equal(asked.length, 1, `Farm ${major} is asked once`);
    assert.deepEqual(
      asked[0]![1],
      major === 2
        ? [record, other].map((path) => ({ path, type: "updated" }))
        : [record, other],
    );
  }

  // 6. Farm 1's server hook joins the plugin only from a Farm 1 compiler.
  for (const major of [2, 1] as const) {
    const plugin = {
      ...(unplugin.raw(undefined, { framework: "farm" }).farm as Record<
        string,
        unknown
      >),
    };
    assert.equal(typeof plugin.configureCompiler, "function");
    assert.equal(typeof plugin.configureServer, "function");
    assert.equal(
      plugin.configureDevServer,
      undefined,
      "Farm 2 refuses the key",
    );
    (plugin.configureCompiler as (compiler: unknown) => void).call(
      plugin,
      farm(major).compiler,
    );
    assert.equal(
      typeof plugin.configureDevServer,
      major === 1 ? "function" : "undefined",
      `Farm ${major}`,
    );
  }
}
