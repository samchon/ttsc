import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import type { ProcessTree } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessTree";
import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the exact workers a run starts for its dependencies and that every
 * way of ending the run ends each of them.
 *
 * A worker that got another environment builds under a key the program never
 * asks for, one that lost its owner's id outlives a killed launcher, and one
 * that is not stopped writes into the removed run directory (#2043).
 *
 * 1. Start nine projects on hosts of two, six and sixty-four processors and read
 *    every request.
 * 2. Refuse one start and fail another later: the others go on.
 * 3. Stop them by promise and by the synchronous exit path.
 * 4. Refuse an inspector, an unwritable run and an empty list.
 *
 * @evidence contracts/testing.md#behavioral-verification The production starter writes its manifest and composes each worker's command, environment and stop.
 * @evidence contracts/testing.md#independent-expectations Worker counts follow the documented bounds of four and eight, and the program path, owner id, shares and environment are written out.
 * @evidence contracts/testing.md#distinguishing-cases Small, medium and wide hosts, a refused start, a late error, referenced and unreferenced workers, both stops and three reasons to start none are separate rows.
 * @evidence contracts/testing.md#execution-ownership The operating system is passed in, so no process starts; the case owns one temporary run directory.
 */
export async function test_dependency_prebuild_workers_follow_the_run_that_asked_for_them(): Promise<void> {
  const root = TestProject.tmpdir("ttsx-prebuild-workers-");
  const projects = Array.from({ length: 9 }, (_, index) =>
    path.join(root, `p${index}`, "tsconfig.json"),
  );
  const start = (
    options: {
      processors?: number;
      projects?: string[];
      runDir?: string;
      unref?: boolean;
      nodeOptions?: string;
      refuse?: number;
    } = {},
  ) => {
    const workers: (ChildProcess & { unrefs: number })[] = [];
    const requests: [string, readonly string[], SpawnOptions][] = [];
    const signals: [number, NodeJS.Signals][] = [];
    const system: ProcessTree.System = {
      platform: "linux",
      spawn: (command, args, request) => {
        requests.push([command, args, request]);
        if (requests.length === options.refuse) throw new Error("EAGAIN");
        const worker = Object.assign(new EventEmitter(), {
          pid: 100 + requests.length,
          exitCode: null,
          signalCode: null,
          unrefs: 0,
          unref: () => {
            worker.unrefs++;
          },
        });
        workers.push(worker as never);
        return worker as never;
      },
      kill: (pid, signal) => {
        signals.push([pid, signal]);
      },
    };
    const stop = RuntimeDependencyPrebuild.start({
      runDir: options.runDir ?? root,
      store: path.join(root, "store"),
      orphanCacheDir: path.join(root, "orphans"),
      entry: path.join(root, "main.ts"),
      tsconfig: path.join(root, "tsconfig.json"),
      projects: options.projects ?? projects,
      projectRoot: root,
      plugins: false,
      processors: options.processors ?? 4,
      unref: options.unref,
      system,
      environment: (manifest) => ({
        MANIFEST: manifest,
        NODE_OPTIONS: options.nodeOptions ?? "--no-deprecation",
      }),
    });
    return { requests, signals, stop, workers };
  };

  const manifest = path.join(root, "prebuild-manifest.json");
  for (const [processors, count] of [
    [2, 4],
    [6, 6],
    [64, 8],
  ] as const) {
    const run = start({ processors });
    assert.equal(run.requests.length, count);
    const served: string[] = [];
    for (const [command, args, options] of run.requests) {
      assert.equal(command, process.execPath);
      const [script, owner, ...share] = args;
      assert.equal(path.basename(script!), "runtimeDependencyPrebuild.js");
      assert.equal(owner, String(process.pid), "the worker follows this one");
      assert.ok(share.length > 0);
      served.push(...share);
      assert.deepEqual(options, {
        cwd: root,
        detached: true,
        env: {
          MANIFEST: manifest,
          NODE_OPTIONS: "--no-deprecation",
          TTSX_RUNTIME_PREBUILD: "1",
        },
        stdio: "ignore",
        windowsHide: true,
      });
    }
    assert.deepEqual(served.sort(), projects, "each project has one worker");
    assert.deepEqual(
      run.workers.map((worker) => worker.unrefs),
      run.workers.map(() => 0),
    );
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest, "utf8")), {
    depCacheDir: path.join(root, "deps"),
    emitDir: path.join(root, "prebuild"),
    emittedSources: {},
    orphanCacheDir: path.join(root, "orphans"),
    projectRoot: root,
    rootDir: root,
    plugins: false,
  });

  // The program builds the share of a worker that never started or broke.
  const partial = start({ refuse: 2, unref: true });
  assert.equal(partial.requests.length, 4);
  assert.deepEqual(
    partial.workers.map((worker) => worker.unrefs),
    [1, 1, 1],
  );
  partial.workers[0]!.emit("error", new Error("ENOENT"));
  partial.stop.sync();
  assert.deepEqual(partial.signals, [
    [-101, "SIGKILL"],
    [-103, "SIGKILL"],
    [-104, "SIGKILL"],
  ]);

  const joined = start({ projects: projects.slice(0, 2) });
  let settled = false;
  const stopped = joined.stop().then(() => {
    settled = true;
  });
  assert.deepEqual(joined.signals, [
    [-101, "SIGKILL"],
    [-102, "SIGKILL"],
  ]);
  joined.workers[0]!.emit("close", null, "SIGKILL");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, "every worker is joined");
  joined.workers[1]!.emit("close", null, "SIGKILL");
  await stopped;

  for (const none of [
    start({ nodeOptions: "--inspect-brk" }),
    start({ runDir: path.join(manifest, "below-a-file") }),
    start({ projects: [] }),
  ]) {
    assert.deepEqual(none.requests, []);
    await none.stop();
    none.stop.sync();
  }
}
