import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { PendingResidentCheckWatchChanges } from "../../../../../packages/ttsc/src/launcher/internal/PendingResidentCheckWatchChanges";
import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { SharedWatchTopologyThread } from "../../../../../packages/ttsc/src/launcher/internal/watch/SharedWatchTopologyThread";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { openWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/openWatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that losing a plugin watcher invalidates execution selection on
 * every later cycle, even though the Program itself is still watched (#3218).
 *
 * 1. Register a project through a pair of worker ports.
 * 2. Refuse only the external plugin directory and change its source silently.
 * 3. Request a source cycle and a delegated cycle after the loss.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology opens registrations, the worker protocol carries its error, and the accumulator decides what the next checks must do.
 * @evidence contracts/testing.md#independent-expectations The edited plugin was never heard. A Program reload can still execute its old binary, so execution must be selected again.
 * @evidence contracts/testing.md#distinguishing-cases A refusal drops a queued source edit. A later ordinary watch loss and a delegated change cannot restore execution reuse. The watch loop and workspace units cover their own handlers.
 * @evidence contracts/testing.md#execution-ownership An in-process endpoint serves the real worker protocol with supplied subscriptions and compiler membership. No native watch, host or thread runs.
 */
export async function test_watch_plugin_loss_reloads_execution(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-plugin-loss-"),
  );
  const cwd = path.join(root, "project");
  const plugin = path.join(root, "plugin");
  const source = path.join(plugin, "main.go");
  const main = path.join(cwd, "main.ts");
  const tsconfig = path.join(cwd, "tsconfig.json");
  fs.mkdirSync(cwd);
  fs.mkdirSync(plugin);
  fs.writeFileSync(tsconfig, '{"files":["main.ts"]}');
  fs.writeFileSync(main, "export {};");
  fs.writeFileSync(source, "package main\n");

  const recorded = recordWatchers(watchDirectoryThroughFsWatch);
  const thread = new EventEmitter();
  const shared = new SharedWatchTopologyThread(
    () =>
      Object.assign(thread, {
        postMessage(opening: WatchTopologyWorkerProtocol.Opening) {
          if ("retire" in opening) {
            thread.emit("exit", 0);
            return;
          }
          openWatchTopology(
            opening.options,
            opening.port,
            (options, callbacks) =>
              new WatchTopology(
                options,
                callbacks,
                (location, recursive, listener) => {
                  if (location === plugin) throw new Error("refused");
                  return recorded.openDirectoryWatch(
                    location,
                    recursive,
                    listener,
                  );
                },
                recorded.openFileWatch,
                fs.readdirSync,
                () => [main],
              ),
          );
        },
      }) as unknown as Worker,
  );
  const pending = new PendingResidentCheckWatchChanges();
  const losses: unknown[] = [];
  const watch = new AsyncWatchTopology(
    { cwd, files: [], projectRoot: cwd, tsconfig },
    {
      onError: (location, error, reload) => {
        losses.push([location, (error as Error).message, reload]);
        pending.lose(reload);
      },
      onFailure: (error) => {
        throw error;
      },
      onInputChange: (change) => pending.push(change),
      onTopologyChange: () => pending.push(undefined, true),
    },
    shared.connect,
  );
  try {
    await watch.refresh(false);
    pending.push({ kind: "compiler", path: main });
    await watch.setExtraInputs([plugin]);
    assert.deepEqual(
      losses,
      [[plugin, "refused", true]],
      "plugin loss did not reach the launcher",
    );
    fs.appendFileSync(source, "// silent edit\n");
    assert.deepEqual(pending.take(), { reload: true });
    pending.lose();
    pending.pushDelegated();
    assert.deepEqual(pending.take(), { reload: true });
  } finally {
    await watch.close();
  }
  assert.ok(recorded.watchers.every((watcher) => !watcher.active));
}
