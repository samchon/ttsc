import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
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
 * 5. Repeat it in the next builds: a reader that holds another text requests one
 *    at once, and the watch is not idle before that is known
 *    (samchon/ttsc#2881).
 * 6. Let nobody tell, fail the question, or rewrite a config: one build follows
 *    after a delay, which doubles only when that build meets a rewrite. Builds
 *    of another reason leave the request alone, a build at once replaces it, a
 *    new series starts over, and closing or a lost thread drops it
 *    (samchon/ttsc#2884).
 *
 * @evidence contracts/testing.md#behavioral-verification Creation admits the new source with one named Program invalidation. A metadata-only notification stays quiet, and a later edit produces one content notification. Neither reloads selection.
 * @evidence contracts/testing.md#independent-expectations The authored before/after bytes and literal notifications distinguish membership invalidation, delayed notification and a genuine edit.
 * @evidence contracts/testing.md#distinguishing-cases Creation admits the new source once, metadata-only late attention stays quiet, and later changed bytes produce one named input notification. A restored text requests a build during one, and none before or long after. A repeated one requests a build at once where a host differs, none where all readers are equal and a later one where nobody knows; the native observer's uncontrolled event scheduling remains exercised by the separate actual fs.watch watch boundaries.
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
 * One repeated in the build after it is left to the hosts, and what they cannot
 * tell to a later build.
 */
async function decidesRewritesByTheBuildTheyFellInto(
  change: WatchInputChange,
): Promise<void> {
  const worker = new SilentWorker();
  const requested: WatchInputChange[] = [];
  const questions: PromiseWithResolvers<WatchMembershipAnswer>[] = [];
  // The requests that wait now.
  const waits: { end: () => void; milliseconds: number }[] = [];
  const delays = () => waits.map(({ milliseconds }) => milliseconds);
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
        const question = Promise.withResolvers<WatchMembershipAnswer>();
        questions.push(question);
        return question.promise;
      },
      onTopologyChange: () => {},
    },
    () => worker as unknown as Worker,
    (end, milliseconds) => {
      const wait = { end, milliseconds };
      waits.push(wait);
      return () => void waits.splice(waits.indexOf(wait), 1);
    },
  );
  const rewrite = (
    changedAt: number,
    rewritten = change,
  ): WatchInputChange[] => {
    worker.emit("message", {
      change: rewritten,
      changedAt,
      event: "rewrite",
    } satisfies WatchTopologyWorkerProtocol.Reply);
    return requested.splice(0);
  };
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  /** One build that rewrites the file, and what its question led to. */
  const build = async (
    answer: WatchMembershipAnswer | Error,
  ): Promise<WatchInputChange[]> => {
    client.beginBuild();
    assert.deepEqual(rewrite(Date.now() + 1), []);
    client.endBuild();
    const [question] = questions.splice(0);
    if (answer instanceof Error) question!.reject(answer);
    else question!.resolve(answer);
    await turn();
    return requested.splice(0);
  };
  /** Let the one request that waits be made. */
  const elapse = (): WatchInputChange[] => {
    const [wait, ...others] = waits.splice(0);
    assert.equal(others.length, 0);
    wait!.end();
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
  // only the readers tell an edit from it (samchon/ttsc#2881).
  for (const [name, answer, expected] of [
    ["equal texts", "same", []],
    ["another text", "moved", [change]],
  ] as const) {
    client.beginBuild();
    assert.deepEqual(rewrite(Date.now() + 1), [], name);
    let idle = false;
    const waiting = client.whenIdle().then(() => (idle = true));
    worker.emit("message", {
      id: worker.requests.at(-1)!.id,
      ok: true,
    } satisfies WatchTopologyWorkerProtocol.Reply);
    await turn();
    assert.equal(idle, false, `${name}: the question is still open`);
    const [question, ...others] = questions.splice(0);
    assert.equal(others.length, 0, name);
    question!.resolve(answer);
    await waiting;
    assert.deepEqual(requested.splice(0), expected, name);
    assert.deepEqual(delays(), [], name);
    client.endBuild();
  }

  // Where nobody can tell, a build follows later. The delay doubles while that
  // very build meets the next rewrite (samchon/ttsc#2884).
  assert.deepEqual(await build("unknown"), []);
  assert.deepEqual(delays(), [1_000]);
  assert.deepEqual(elapse(), [change]);
  assert.deepEqual(await build(new Error("pipe closed")), []);
  assert.deepEqual(delays(), [2_000], "a failed question answers nothing");
  // Another reason starts builds that rewrite it. The request stands, also
  // when one of them is proved, and its delay does not grow.
  assert.deepEqual(await build("unknown"), []);
  assert.deepEqual(await build("same"), []);
  assert.deepEqual(delays(), [2_000]);
  assert.deepEqual(elapse(), [change]);
  // The request came while a build ran, so the next one is the one it asked
  // for, and what the running one met needs no other.
  client.beginBuild();
  assert.deepEqual(rewrite(Date.now() + 1), []);
  questions.splice(0)[0]!.resolve("unknown");
  await turn();
  assert.deepEqual(delays(), [4_000]);
  assert.deepEqual(elapse(), [change]);
  assert.deepEqual(rewrite(Date.now() + 1), []);
  questions.splice(0)[0]!.resolve("unknown");
  await turn();
  assert.deepEqual(delays(), []);
  client.endBuild();
  assert.deepEqual(await build("unknown"), []);
  assert.deepEqual(delays(), [8_000]);
  // A difference needs its build at once, which stands for the later one.
  assert.deepEqual(await build("moved"), [change]);
  assert.deepEqual(delays(), []);
  // The build asked for later passed without a rewrite, so the next one is a
  // first one again, and its series begins with the first delay.
  assert.deepEqual(await build("unknown"), []);
  assert.deepEqual(elapse(), [change]);
  for (let count = 0; count < 2; ++count) {
    client.beginBuild();
    client.endBuild();
  }
  client.beginBuild();
  assert.deepEqual(rewrite(Date.now() + 1), [change]);
  client.endBuild();
  assert.deepEqual(await build("unknown"), []);
  assert.deepEqual(delays(), [1_000]);
  // A build requested at once makes the later one needless.
  for (let count = 0; count < 2; ++count) {
    client.beginBuild();
    client.endBuild();
  }
  client.beginBuild();
  assert.deepEqual(delays(), [1_000], "builds of another reason leave it");
  assert.deepEqual(rewrite(Date.now() + 1), [change]);
  assert.deepEqual(delays(), []);
  client.endBuild();
  // No delay is longer than a timer can be.
  assert.deepEqual(await build("unknown"), []);
  for (let last = 1_000; last < 2 ** 31 - 1; ) {
    elapse();
    await build("unknown");
    last = Math.min(last * 2, 2 ** 31 - 1);
    assert.deepEqual(delays(), [last]);
  }
  elapse();
  await build("unknown");
  assert.deepEqual(delays(), [2 ** 31 - 1]);
  assert.deepEqual(await build("moved"), [change]);

  // This process reads a config on its own, so no host is asked about one.
  const config: WatchInputChange = { kind: "config", path: "tsconfig.json" };
  client.beginBuild();
  assert.deepEqual(rewrite(Date.now() + 1, config), [config]);
  client.beginBuild();
  assert.deepEqual(rewrite(Date.now() + 1, config), []);
  await turn();
  assert.equal(questions.length, 0);
  assert.deepEqual(delays(), [1_000]);
  assert.deepEqual(elapse(), [config]);

  for (let count = 0; count < 2; ++count) {
    client.beginBuild();
    client.endBuild();
  }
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
  assert.deepEqual(await build("unknown"), []);
  assert.deepEqual(delays(), [1_000]);
  client.beginBuild();
  assert.deepEqual(rewrite(Date.now() + 1), []);
  const closed = client.close();
  assert.deepEqual(delays(), [], "a closing watch drops what waits");
  questions[0]!.resolve("moved");
  await turn();
  assert.deepEqual(requested, [], "a closing watch requests no build");
  worker.emit("message", {
    id: worker.requests.at(-1)!.id,
    ok: true,
  } satisfies WatchTopologyWorkerProtocol.Reply);
  worker.emit("exit", 0);
  await closed;
  await dropsWhatWaitsWithItsThread(change);
}

/** Lose the thread of a watch nobody can ask while a later build waits. */
async function dropsWhatWaitsWithItsThread(
  change: WatchInputChange,
): Promise<void> {
  const worker = new SilentWorker();
  const failures: unknown[] = [];
  const requested: WatchInputChange[] = [];
  let waiting = 0;
  const client = new AsyncWatchTopology(
    { cwd: process.cwd(), files: ["index.ts"], tsconfig: "tsconfig.json" },
    {
      onError: (_location, error) => {
        throw error;
      },
      onFailure: (error) => failures.push(error),
      onInputChange: (input) => requested.push(input),
      onTopologyChange: () => {},
    },
    () => worker as unknown as Worker,
    () => {
      ++waiting;
      return () => void --waiting;
    },
  );
  for (const rewritten of [change, change]) {
    client.beginBuild();
    worker.emit("message", {
      change: rewritten,
      changedAt: Date.now() + 1,
      event: "rewrite",
    } satisfies WatchTopologyWorkerProtocol.Reply);
    client.endBuild();
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requested, [change], "only the first one is at once");
  assert.equal(waiting, 1);
  worker.emit("error", new Error("lost"));
  assert.equal(waiting, 0);
  assert.equal(failures.length, 1);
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
