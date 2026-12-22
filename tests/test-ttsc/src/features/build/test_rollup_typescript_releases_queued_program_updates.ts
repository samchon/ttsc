import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the build's Rollup plugin cancels every update its watch program
 * still has queued when that program closes.
 *
 * TypeScript 6 leaves a 250 ms update queued after a close. It reopens the
 * watchers, so the build never exits. `patches/README.md` names the backport,
 * and this case guards the behavior with or without it.
 *
 * 1. Queue updates before and during a close, and require their cancellation.
 * 2. Deliver, clear and replace updates as an unpatched host would.
 * 3. Keep a live watch open until its own stop, and close repeatedly.
 * 4. Close a program that throws, and a host without one of the timer functions.
 *
 * @evidence contracts/testing.md#behavioral-verification The hooks of both published entries of the installed plugin run; the case passes the watch program and the system timers through the plugin's `typescript` option and observes queued, cancelled and delivered updates.
 * @evidence contracts/testing.md#independent-expectations A closed program owns no update, a live one owns all of them, and an update arrives with the arguments it was queued with. No expectation reads the plugin's own bookkeeping.
 * @evidence contracts/testing.md#distinguishing-cases A delivered or cleared update is not cancelled again. `buildEnd` closes a one-off build and leaves a watch open. A failing close still cancels and keeps its own error.
 * @evidence contracts/testing.md#execution-ownership The authored watch program compiles nothing and opens no watcher, so the case starts no process and waits for no timer.
 */
export async function test_rollup_typescript_releases_queued_program_updates(): Promise<void> {
  const require = createRequire(
    fileURLToPath(
      new URL("../../../../../config/package.json", import.meta.url),
    ),
  );
  const ts: typeof import("ts-legacy") = require("typescript");
  const published = require.resolve("@rollup/plugin-typescript");
  const root = TestProject.tmpdir("ttsc-build-timers-");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(path.join(root, "input.ts"), "export {};\n");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({
      files: ["input.ts"],
      compilerOptions: { module: "esnext", noLib: true, types: [] },
    }),
  );

  for (const create of [
    require("@rollup/plugin-typescript"),
    (await import(new URL("../es/index.js", pathToFileURL(published)).href))
      .default,
  ] as ((options: object) => IPlugin)[]) {
    /** Start one build whose program and timers belong to this case. */
    const open = (
      props: {
        close?: (host: IHost) => void;
        missing?: "setTimeout" | "clearTimeout";
        watchMode?: boolean;
      } = {},
    ) => {
      const queued = new Map<object, () => void>();
      const cancelled: object[] = [];
      const hosts: IHost[] = [];
      let closed = 0;
      const sys: Record<string, unknown> = {
        ...ts.sys,
        setTimeout: (
          callback: (...args: unknown[]) => void,
          _milliseconds: number,
          ...args: unknown[]
        ) => {
          const timer = {};
          queued.set(timer, () => {
            queued.delete(timer);
            callback(...args);
          });
          return timer;
        },
        clearTimeout: (timer: object) => {
          cancelled.push(timer);
          queued.delete(timer);
        },
      };
      if (props.missing !== undefined) delete sys[props.missing];
      const plugin = create({
        filterRoot: false,
        tsconfig,
        typescript: {
          ...ts,
          sys,
          createWatchProgram: (host: IHost) => {
            hosts.push(host);
            return {
              close: () => {
                ++closed;
                props.close?.(host);
              },
            };
          },
        },
      });
      const context = {
        addWatchFile: () => {},
        error: (message: unknown): never => {
          throw new Error(String(message));
        },
        meta: { watchMode: props.watchMode === true },
        warn: () => {},
      };
      const start = () => {
        plugin.buildStart.call(context, {});
        return hosts.at(-1)!;
      };
      return {
        cancelled,
        closed: () => closed,
        end: () => plugin.buildEnd.call(context),
        host: start(),
        queued,
        start,
        stop: () => plugin.closeWatcher.call(context),
      };
    };
    const never = () => assert.fail("a closed program updates nothing");

    // 1. What a close leaves behind.
    const build = open({ close: (host) => void host.setTimeout!(never, 250) });
    build.host.setTimeout!(never, 250);
    build.host.setTimeout!(never, 0);
    build.end();
    assert.equal(build.closed(), 1);
    assert.equal(build.queued.size, 0);
    assert.equal(build.cancelled.length, 3, "one of them queued by the close");

    // 2. Updates of a live program.
    const live = open();
    const received: unknown[][] = [];
    const update = (...args: unknown[]) => void received.push(args);
    live.host.setTimeout!(update, 250, "program", 1);
    const replaced = live.host.setTimeout!(never, 250);
    live.host.clearTimeout!(replaced);
    assert.deepEqual(live.cancelled, [replaced]);
    for (const deliver of [...live.queued.values()]) deliver();
    assert.deepEqual(received, [["program", 1]]);
    live.end();
    assert.deepEqual(live.cancelled, [replaced], "neither is cancelled again");

    // 3. A watch owns its updates until it stops, and a new build owns new ones.
    const watch = open({ watchMode: true });
    watch.host.setTimeout!(never, 250);
    watch.end();
    assert.equal(watch.start(), watch.host, "one program serves the watch");
    assert.equal(watch.closed(), 0);
    assert.equal(watch.queued.size, 1);
    watch.stop();
    watch.stop();
    assert.equal(watch.queued.size, 0);
    assert.equal(watch.cancelled.length, 1);
    const twice = open();
    twice.host.setTimeout!(never, 250);
    const second = twice.start();
    assert.notEqual(second, twice.host);
    assert.equal(twice.queued.size, 0, "the next build closes the previous one");
    second.setTimeout!(never, 250);
    twice.end();
    assert.equal(twice.queued.size, 0);

    // 4. Failures and systems without timers.
    const failure = new Error("owned watcher close failed");
    const failing = open({
      close: () => {
        throw failure;
      },
    });
    failing.host.setTimeout!(never, 250);
    assert.throws(failing.end, (error) => error === failure);
    assert.equal(failing.queued.size, 0);
    for (const missing of ["setTimeout", "clearTimeout"] as const) {
      const bare = open({ missing });
      bare.host.setTimeout?.(update, 250);
      bare.end();
      assert.equal(bare.closed(), 1, `a system without ${missing} closes`);
      assert.deepEqual(bare.cancelled, []);
    }
  }
}

interface IHost {
  clearTimeout?(timer: object): void;
  setTimeout?(
    callback: (...args: unknown[]) => void,
    milliseconds: number,
    ...args: unknown[]
  ): object;
}

interface IPlugin {
  buildEnd(this: object): void;
  buildStart(this: object, options: object): void;
  closeWatcher(this: object): void;
}
