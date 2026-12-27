import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that concurrent requests share only equivalent tag selections.
 * A second project can join the first before either has a completed reading.
 *
 * 1. Queue two projects and repeat the first request before the worker runs.
 * 2. Compare both replies and the cache entries with the requested roots.
 * 3. Supply caller flags and then remove the hook to permit one shared run.
 * 4. Restore the hook during a queued refresh and require a new selection.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises the production queue, request sharing, publication and cache-only proof with an in-process worker.
 * @evidence contracts/testing.md#independent-expectations The responder echoes the project it was asked about. The case specifies the expected roots and request counts.
 * @evidence contracts/testing.md#distinguishing-cases Equal and different projects overlap with one empty GOFLAGS variable. Explicit flags and an absent batch directory each restore sharing.
 * @evidence contracts/testing.md#execution-ownership One private folder and one event emitter serve the unit. The finally block retires the worker without starting a thread or process.
 */
export async function test_plugin_build_environment_queues_project_flags(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-queued-flags-"),
  );
  const batch = path.join(root, "internal", "batch");
  fs.mkdirSync(batch, { recursive: true });
  const env = { TTSC_TSGO_SOURCE: root, GOFLAGS: "" };
  const scope = { cwd: () => root, env };
  const requests: string[] = [];
  const worker = Object.assign(new EventEmitter(), {
    ref: () => {},
    unref: () => {},
    postMessage({ projectRoot }: { projectRoot: string }): void {
      requests.push(projectRoot);
      worker.emit("message", { environment: projectRoot, witness: new Map() });
    },
  });
  const { prepare, cached, cachedAll } = PluginBuildEnvironmentReadings;
  const start = () => worker as unknown as Worker;
  const ask = (project: string, refresh = false) =>
    prepare("plugin", refresh, project, scope, start);
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  try {
    const replies = await Promise.all([
      ask("first"),
      ask("second"),
      ask(first),
    ]);
    assert.deepEqual(
      replies,
      [first, second, first],
      "joined a different project's pending flag query",
    );
    assert.deepEqual(requests, [first, second]);
    assert.equal(cached("plugin", scope, "first"), first);
    assert.equal(cachedAll(["plugin"], scope, second).get("plugin"), second);
    assert.equal(cached("plugin", scope), undefined);

    env.GOFLAGS = "-tags=explicit";
    await Promise.all([ask(first), ask(second)]);
    assert.deepEqual(requests, [first, second, first]);
    fs.rmdirSync(batch);
    env.GOFLAGS = "";
    await Promise.all([ask(second), ask(first)]);
    assert.deepEqual(requests, [first, second, first, second]);
    assert.equal(cached("plugin", scope), second);

    const pending = ask(first, true);
    fs.mkdirSync(batch);
    await assert.rejects(pending, /could not be qualified/);
    assert.equal(cached("plugin", scope, second), undefined);
    assert.equal(await ask(second), second);
  } finally {
    worker.emit("exit", 0);
  }
}
