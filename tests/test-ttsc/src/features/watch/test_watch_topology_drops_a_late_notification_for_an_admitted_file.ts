import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies source topology decisions with authored compiler membership.
 *
 * Supplied subscriptions retain the original ordered notifications and handle
 * lifetimes. Literal absolute membership is supplied separately from actual
 * config parsing, path ownership and source fingerprint decisions.
 *
 * 1. Admit the authored seed member and register its recorded observers.
 * 2. Supply the added member before its creation event and require one Program
 *    invalidation.
 * 3. Contrast admitted-byte late attention with a later actual content edit.
 * 4. Change the text and restore it before the watch decides: require no edit but
 *    one rewrite, which requests one more build only when a build ran at that
 *    time and the build before saw none (samchon/ttsc#2306).
 * 5. Repeat it in the next builds: only a host that holds another text requests
 *    one, and the watch is not idle before that is known (samchon/ttsc#2881).
 *
 * @evidence contracts/testing.md#behavioral-verification Creation admits the new source with one named Program invalidation. A metadata-only notification stays quiet, and a later edit produces one content notification. Neither reloads selection.
 * @evidence contracts/testing.md#independent-expectations The authored before/after bytes and literal notifications distinguish membership invalidation, delayed notification and a genuine edit.
 * @evidence contracts/testing.md#distinguishing-cases Creation admits the new source once, metadata-only late attention stays quiet, and later changed bytes produce one named input notification. A restored text requests a build during one, and none before or long after. A repeated one requests a build only where a host differs, against equal, failed and closing ones; the native observer's uncontrolled event scheduling remains exercised by the separate actual fs.watch watch boundaries.
 * @evidence contracts/testing.md#execution-ownership Actual source WatchTopology and directory adapters consume recorded notifications and explicitly supplied absolute compiler membership. This unit starts no compiler process or native watcher; retained native E2E cases own compiler population and physical delivery. Every original semantic assertion remains in this unit.
 */
export async function test_watch_topology_drops_a_late_notification_for_an_admitted_file() {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-watch-late-notification-"),
  );
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { module: "commonjs", noEmit: true, strict: true },
      include: ["src"],
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "src", "seed.ts"),
    "export const seed = 1;\n",
    "utf8",
  );

  const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
  const changes: WatchInputChange[] = [];
  const rewrites: { change: WatchInputChange; changedAt: number }[] = [];
  let topologyChanges = 0;
  let compilerInputs = [path.join(root, "src", "seed.ts")];
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onRewrite: (change, changedAt) => rewrites.push({ change, changedAt }),
      onTopologyChange: () => {
        topologyChanges += 1;
      },
    },
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    () => compilerInputs,
  );
  try {
    topology.refresh(false);
    await topology.whenIdle();
    changes.length = 0;
    topologyChanges = 0;

    const value = path.join(root, "src", "later", "value.ts");
    fs.mkdirSync(path.dirname(value));
    fs.writeFileSync(value, "export const value = 1;\n", "utf8");
    compilerInputs = [...compilerInputs, value];
    deliverWatchEvent(watchers, path.dirname(value), "rename");
    await topology.whenIdle();
    assert.equal(topologyChanges, 0);
    assert.deepEqual(changes.splice(0), [
      { invalidate: true, kind: "compiler", path: value },
    ]);

    fs.utimesSync(value, new Date(0), new Date(0));
    deliverWatchEvent(watchers, value, "change");
    await topology.whenIdle();
    assert.deepEqual(
      [...changes],
      [],
      "a notification for bytes the refresh admitted was reported",
    );

    fs.writeFileSync(value, "export const value = 2;\n", "utf8");
    deliverWatchEvent(watchers, value, "change");
    await topology.whenIdle();
    assert.deepEqual(
      changes.map((change) => change.path),
      [value],
      "an edit after admission was not reported",
    );
    assert.deepEqual(changes, [{ kind: "compiler", path: value }]);
    assert.equal(topologyChanges, 0);

    // The file leaves its text and returns to it before the watch decides, so
    // only its metadata tells that something stood between.
    rewrites.length = 0;
    fs.writeFileSync(value, "export const value = 33;\n", "utf8");
    fs.writeFileSync(value, "export const value = 2;\n", "utf8");
    fs.utimesSync(value, new Date(), new Date(Date.now() + 1_000));
    deliverWatchEvent(watchers, value, "change");
    await topology.whenIdle();
    assert.equal(changes.length, 1, "a restored text is no edit by itself");
    assert.deepEqual(
      rewrites.map(({ change }) => change),
      [{ kind: "compiler", path: value }],
      "the caller learns that the file was written again",
    );
    await decidesRewritesByTheBuildTheyFellInto(rewrites[0]!.change);
  } finally {
    topology.close();
  }
  assert.ok(watchers.every((watcher) => !watcher.active));
}

/**
 * Put rewrites to the launcher's side of the watch: one that fell into a
 * running build requests one more build, and one outside a build requests none.
 * One repeated in the build after it is left to the hosts.
 */
async function decidesRewritesByTheBuildTheyFellInto(
  change: WatchInputChange,
): Promise<void> {
  const worker = new SilentWorker();
  const requested: WatchInputChange[] = [];
  const questions: PromiseWithResolvers<boolean>[] = [];
  const client = new AsyncWatchTopology(
    { cwd: process.cwd(), files: [], tsconfig: "tsconfig.json" },
    {
      onError: (_location, error) => {
        throw error;
      },
      onFailure: (error) => {
        throw error;
      },
      onInputChange: (input) => requested.push(input),
      onRepeatedRewrite: (file) => {
        assert.equal(file, change.path);
        const question = Promise.withResolvers<boolean>();
        questions.push(question);
        return question.promise;
      },
      onTopologyChange: () => {},
    },
    () => worker as unknown as Worker,
  );
  const rewrite = (changedAt: number): WatchInputChange[] => {
    worker.emit("message", {
      change,
      changedAt,
      event: "rewrite",
    } satisfies WatchTopologyWorkerProtocol.Reply);
    return requested.splice(0);
  };
  assert.deepEqual(rewrite(Date.now()), [], "no build ran yet");
  client.beginBuild();
  assert.deepEqual(
    rewrite(Date.now() - 60_000),
    [],
    "the build read a file written before it began as it is",
  );
  assert.deepEqual(
    rewrite(Date.now() + 1),
    [change],
    "a running build may have read what stood between",
  );
  client.endBuild();
  assert.equal(questions.length, 0, "a first rewrite needs no question");
  // A generator writes its output again, with equal bytes, in every build, so
  // only a host with another text tells an edit from it (samchon/ttsc#2881).
  for (const [name, answer, expected] of [
    ["equal texts", false, []],
    ["another text", true, [change]],
    ["a failed question", new Error("pipe closed"), []],
  ] as const) {
    client.beginBuild();
    assert.deepEqual(rewrite(Date.now() + 1), [], name);
    let idle = false;
    const waiting = client.whenIdle().then(() => (idle = true));
    worker.emit("message", {
      id: worker.requests.at(-1)!.id,
      ok: true,
    } satisfies WatchTopologyWorkerProtocol.Reply);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(idle, false, `${name}: the question is still open`);
    const [question, ...others] = questions.splice(0);
    assert.equal(others.length, 0, name);
    if (answer instanceof Error) question!.reject(answer);
    else question!.resolve(answer);
    await waiting;
    assert.deepEqual(requested.splice(0), expected, name);
    client.endBuild();
  }
  client.beginBuild();
  client.endBuild();
  assert.deepEqual(
    rewrite(Date.now() + 60_000),
    [],
    "a rewrite after the build concerns none",
  );
  client.beginBuild();
  assert.deepEqual(
    rewrite(Date.now() + 1),
    [change],
    "a later build is asked for again",
  );
  client.beginBuild();
  assert.deepEqual(rewrite(Date.now() + 1), []);
  const closed = client.close();
  questions[0]!.resolve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requested, [], "a closing watch requests no build");
  worker.emit("message", {
    id: worker.requests.at(-1)!.id,
    ok: true,
  } satisfies WatchTopologyWorkerProtocol.Reply);
  worker.emit("exit", 0);
  await closed;
}

/** A worker without a thread, which records the requests it receives. */
class SilentWorker extends EventEmitter {
  public readonly requests: { id: number }[] = [];

  public postMessage(request: { id: number }): void {
    this.requests.push(request);
  }

  public async terminate(): Promise<number> {
    return 0;
  }
}
