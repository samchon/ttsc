import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { InotifyQueueGauge } from "../../../../../packages/ttsc/src/launcher/internal/watch/InotifyQueueGauge";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { createFilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/createFilesystemWatch";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a burst that may have overflowed the inotify queue is reported, and
 * an edit it swallowed still starts a build (samchon/ttsc#2232).
 *
 * The kernel drops events while its queue is full, and libuv discards the
 * notice. Nothing compared the files afterwards, so an edit saved during a
 * package install stayed unbuilt until the next save.
 *
 * 1. With a queue of eight events, hear three in one read and three in the next.
 *    Nobody is told of a loss. Hear six in one read. Every open watch is told
 *    once.
 * 2. Close a watch and let its unread events finish the burst. The open watch is
 *    told, the closed one hears nothing, and its handle closes after the read.
 *    Refuse a registration for lack of watches while a closed handle still
 *    holds one. The handle is released, the registration succeeds and a
 *    possible loss is told. A refusal with nothing to release, or for another
 *    reason, throws. Replace a watch during a notice. Its successor first
 *    hears the next notice (#3132).
 * 3. Take the thread's watch of two platforms: Linux counts all its watches
 *    together, and macOS uses the system's own watch as it is.
 * 4. Edit a member of a watched project without any event of its own while other
 *    entries fill the queue. The edit is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The real gauge counts authored callbacks, and the real topology recovers the edit through the gauge's notice alone.
 * @evidence contracts/testing.md#independent-expectations The queue size, the number of callbacks per read and the edited file are authored, so whether a loss is possible is known before the gauge answers.
 * @evidence contracts/testing.md#distinguishing-cases Six callbacks over two reads against six in one, an open watch against a closed one, a refusal a release cures against two it cannot. Without the gauge step 4 reports nothing.
 * @evidence contracts/testing.md#execution-ownership The case drives the read boundary itself and uses recorded watches over a test-owned directory; no native watch opens, so it runs on every platform.
 */
export const test_inotify_queue_gauge_reports_a_burst_that_may_have_lost_events =
  async (): Promise<void> => {
    const pending: Array<() => void> = [];
    const endRead = (): void => {
      for (const callback of pending.splice(0)) callback();
    };
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    let refusals: string[] = [];
    const gauge = new InotifyQueueGauge(
      ((location: fs.PathLike, options: never, listener: never) => {
        const code = refusals.shift();
        if (code !== undefined)
          throw Object.assign(new Error(`refused: ${code}`), { code });
        return recorder.openFileWatch(location, options, listener);
      }) as unknown as FilesystemWatch,
      8,
      (callback) => pending.push(callback),
    );
    const heard: string[] = [];
    const open = (name: string) =>
      gauge.watch(name, { persistent: true }, (_event, filename) =>
        heard.push(`${name}:${filename}`),
      );
    const burst = (index: number, count: number): void => {
      for (let event = 0; event < count; ++event)
        recorder.watchers[index]!.listener("change", "entry");
    };
    const losses = (): string[] =>
      heard.splice(0).filter((entry) => entry.endsWith(":null"));

    const first = open("first");
    open("second");
    for (let read = 0; read < 2; ++read) {
      burst(0, 3);
      endRead();
    }
    assert.equal(heard.length, 6);
    assert.deepEqual(losses(), []);

    burst(0, 3);
    burst(1, 3);
    endRead();
    assert.deepEqual(losses(), ["first:null", "second:null"]);

    burst(1, 1);
    first.close();
    first.close();
    assert.equal(recorder.watchers[0]!.active, true, "its events still count");
    burst(0, 3);
    assert.deepEqual(heard.splice(0), ["second:entry", "second:null"]);
    endRead();
    assert.equal(recorder.watchers[0]!.active, false);

    const third = open("third");
    third.close();
    refusals = ["ENOSPC"];
    open("fourth");
    assert.equal(recorder.watchers[2]!.active, false, "released for the retry");
    assert.equal(recorder.watchers.length, 4);
    endRead();
    assert.deepEqual(losses(), ["second:null", "fourth:null"]);
    refusals = ["ENOSPC"];
    assert.throws(() => open("fifth"), /ENOSPC/);
    open("sixth").close();
    refusals = ["ENOENT"];
    assert.throws(() => open("seventh"), /ENOENT/);
    endRead();

    // A notification can replace another watch before its turn.
    const replace = gauge.watch("owner", { persistent: true }, (_, entry) => {
      if (entry !== null) return;
      retiring.close();
      open("replacement");
    });
    const retiring = open("retiring");
    burst(1, 4);
    assert.deepEqual(
      losses(),
      ["second:null", "fourth:null"],
      "loss reached a retired subscription",
    );
    replace.close();
    endRead();
    burst(1, 4);
    assert.deepEqual(losses(), [
      "second:null",
      "fourth:null",
      "replacement:null",
    ]);
    endRead();

    // Only Linux drops events without a notice of its own.
    const native = recorder.openFileWatch as FilesystemWatch;
    assert.equal(createFilesystemWatch("darwin", native, 8), native);
    const linux = createFilesystemWatch("linux", native, 8);
    const told: (string | null)[] = [];
    for (const name of ["one", "two"])
      linux(name, { persistent: true }, (_event, filename) =>
        told.push(filename),
      );
    for (const { listener } of [0, 0, 1, 1].map(
      (index) => recorder.watchers.slice(-2)[index]!,
    ))
      listener("change", "entry");
    assert.deepEqual(
      told.filter((name) => name === null),
      [null, null],
      "both share one queue",
    );

    await recoversASwallowedEdit();
  };

async function recoversASwallowedEdit(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-overflow-"),
  );
  const source = path.join(root, "src", "main.ts");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(source, "export const value = 1;\n", "utf8");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
    "utf8",
  );
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const gauge = new InotifyQueueGauge(recorder.openFileWatch, 8);
  const changes: WatchInputChange[] = [];
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    (location, recursive, listener) =>
      watchDirectoryThroughFsWatch(location, recursive, listener, gauge.watch),
    gauge.watch,
    fs.readdirSync,
    () => [source],
  );
  try {
    topology.refresh(false);
    await topology.whenIdle();
    assert.deepEqual(changes, []);

    fs.writeFileSync(source, "export const value = 22;\n", "utf8");
    const other = recorder.watchers.find((watcher) => watcher.active);
    assert.ok(other);
    const install = (events: number): void => {
      for (let event = 0; event < events; ++event)
        other.listener("change", `unrelated${event}.log`);
    };
    install(3);
    await topology.whenIdle();
    assert.deepEqual(changes, [], "a small burst lost nothing");
    // The gauge starts its next count after this turn's check phase.
    await new Promise<void>((resolve) => setImmediate(resolve));
    install(4);
    await topology.whenIdle();
    assert.deepEqual(changes, [{ kind: "compiler", path: source }]);
  } finally {
    topology.close();
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
