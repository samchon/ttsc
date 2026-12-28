import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { openIsolatedRecursiveWatch } from "../../../../packages/unplugin/src/core/observer/openIsolatedRecursiveWatch";
import { openRecursiveWatch } from "../../../../packages/unplugin/src/core/observer/openRecursiveWatch";
import { selectRecursiveWatch } from "../../../../packages/unplugin/src/core/observer/selectRecursiveWatch";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import type { TtscProjectMutationTracker } from "../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { WATCH_BROKER } from "../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { getWatchBroker } from "../../../../packages/unplugin/src/core/transform/tracker/broker/getWatchBroker";
import { openBrokeredWatch } from "../../../../packages/unplugin/src/core/transform/tracker/broker/openBrokeredWatch";
import { registerBrokeredMutationTracker } from "../../../../packages/unplugin/src/core/transform/tracker/broker/registerBrokeredMutationTracker";
import { usesWatchBroker } from "../../../../packages/unplugin/src/core/transform/tracker/broker/usesWatchBroker";
import { createHostInputMutationTracker } from "../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { LINUX_WATCH_HELPER } from "../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { usesLinuxWatchHelper } from "../../../../packages/unplugin/src/core/transform/tracker/linux/usesLinuxWatchHelper";
import { openDirectoryWatch } from "../../../../packages/unplugin/src/core/transform/tracker/openDirectoryWatch";
import { settleOpenedDirectoryWatches } from "../../../../packages/unplugin/src/core/transform/tracker/settleOpenedDirectoryWatches";
import { TestProject } from "../../../utils/src/TestProject";
import { supplyHelperProcess } from "../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies each opener of a watch asks its helper process for exactly the
 * caller's scope, passes on every kind of answer, and ends what it owns.
 *
 * Silence of a watch lets a generation be served without a read. An opener that
 * asked for less, lost a notice, or spoke after its close would make that
 * silence false, on a platform the machine running the tests may not be.
 *
 * 1. Assert which backend every platform and filesystem view selects.
 * 2. Open an observer scope and a tracker through the broker, answer each kind of
 *    message, then close, time out and fail them.
 * 3. Open the same scopes through the Linux helper, and prune them.
 * 4. Open both trackers over a supplied watch and over this system's own backend,
 *    then break and close them.
 *
 * @evidence contracts/testing.md#behavioral-verification The openers, the backend predicates and both tracker constructors run whole over supplied processes; every request line, notice and lifecycle state is asserted.
 * @evidence contracts/testing.md#independent-expectations The requests and answers are the protocol of `ttsc __watch`. A gap, an unnamed event and a late readiness must each cause a recheck, because each one can hide a change.
 * @evidence contracts/testing.md#distinguishing-cases Three platforms by four filesystem views, two scopes on one process, answers before and after a close or a failure, partial proof, a wait without an answer, failing cleanup, recursive and single directories, and a supplied watch.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers each backend on every system. No process and no native watch runs, and both process-wide holders are restored.
 */
export async function test_watch_openers_own_their_watches_on_every_system(): Promise<void> {
  const broker = WATCH_BROKER.current;
  const helper = LINUX_WATCH_HELPER.current;
  try {
    assertSelection();
    await assertIsolatedScope();
    await assertBrokeredTracker();
    await assertBrokeredEndings();
    await assertLinuxScopes();
    await assertTrackers();
  } finally {
    WATCH_BROKER.current = broker;
    LINUX_WATCH_HELPER.current = helper;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
  }
}

const BINARY = "/supplied/ttsc-watch-openers";

/** Every reaction to an answer that a promise carries. */
const turn = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

/** Create a directory with these files, named as the system names it. */
const directoryOf = (files: Record<string, string>): string => {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-watch-openers-"),
  );
  TestProject.writeFiles(root, files);
  return root;
};

/** Take the requests a helper process received since the last call. */
const requestsOf = (
  child: ReturnType<typeof supplyHelperProcess>["children"][0],
): object[] =>
  String(child.stdin.read() ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as object);

/** Start a broker over a supplied process, as the holder of this process. */
const startBroker = () => {
  const processes = supplyHelperProcess();
  WATCH_BROKER.current = undefined;
  const current = getWatchBroker({
    execPath: "/supplied/node",
    fseventsBinding: () => null,
    platform: "win32",
    resolveBinary: () => BINARY,
    spawn: processes.spawn,
    warnMissingBinding: () => assert.fail("Windows needs no binding"),
  });
  const child = processes.children[0]!;
  const references: boolean[] = [];
  Object.assign(child, {
    ref: () => references.push(true),
    unref: () => references.push(false),
  });
  return {
    child,
    current,
    references,
    requests: () => requestsOf(child),
    say: (message: object) => child.emit("message", message),
  };
};

/** Start a Linux helper over a supplied process, as this process's holder. */
const startLinuxHelper = () => {
  const processes = supplyHelperProcess();
  LINUX_WATCH_HELPER.current = undefined;
  // A binary that ended before it answered is not started again.
  LINUX_WATCH_HELPER.refused.delete(BINARY);
  const current = getLinuxWatchHelper({
    resolveBinary: () => BINARY,
    spawn: processes.spawn,
  });
  assert.ok(current);
  const child = processes.children[0]!;
  return {
    child,
    requests: () => requestsOf(child),
    say: async (message: object) => {
      child.stdout.write(JSON.stringify(message) + "\n");
      for (let count = 0; count < 5; count += 1) await turn();
    },
  };
};

function assertSelection(): void {
  const native = DEFAULT_FILESYSTEM_OPERATIONS;
  const supplied: TtscTransformFilesystemOperations = {
    ...native,
    watch: () => ({ close: () => undefined }),
  };
  for (const [platform, broker] of [
    ["win32", true],
    ["darwin", true],
    ["linux", false],
    ["freebsd", false],
  ] as const) {
    const foreign = platform === "linux" ? "win32" : "linux";
    for (const [name, view, brokered, linux] of [
      ["host view", native, broker, !broker],
      ["named host view", { ...native, platform }, broker, !broker],
      ["foreign view", { ...native, platform: foreign }, false, false],
      ["supplied watch", supplied, false, false],
    ] as const) {
      const row = `${platform}: ${name}`;
      assert.equal(usesWatchBroker(view, platform), brokered, row);
      assert.equal(usesLinuxWatchHelper(view, platform), linux, row);
    }
    assert.equal(
      selectRecursiveWatch(platform),
      broker ? openIsolatedRecursiveWatch : openRecursiveWatch,
      platform,
    );
  }
}

async function assertIsolatedScope(): Promise<void> {
  const root = directoryOf({ "a.ts": "" });
  const { child, current, requests, say } = startBroker();
  const heard: [string, string | null][] = [];
  let errors = 0;
  const open = () =>
    openIsolatedRecursiveWatch(
      root,
      (type, file) => heard.push([type, file]),
      () => (errors += 1),
    );
  const scope = open();
  assert.deepEqual(requests(), [
    {
      allEvents: true,
      locations: [{ directory: root, recursive: true }],
      id: 1,
      op: "add",
    },
  ]);
  assert.equal(current.registrations.get(1)?.drains, false);
  await turn();
  assert.deepEqual(heard, [], "nothing is ready yet");

  // Each notice that can hide a change asks for a recheck.
  const event = { directory: root, eventType: "change", id: 1 };
  say({ ...event, filename: "a.ts" });
  say({ ...event, filename: null });
  assert.deepEqual(heard.splice(0), [
    ["change", path.join(root, "a.ts")],
    ["change", null],
  ]);
  say({ id: 1, ready: true });
  await turn();
  say({ gap: true, id: 1 });
  say({ id: 1 });
  assert.deepEqual(heard.splice(0), [
    ["rename", null],
    ["rename", null],
    ["rename", null],
  ]);

  // A failure is told once, and a failed scope asks for no recheck.
  say({ failed: true, id: 1 });
  say({ failed: true, id: 1 });
  say({ gap: true, id: 1 });
  assert.equal(errors, 1);
  assert.deepEqual(heard, []);

  // A scope closed before its answer stays silent, and the process serves on.
  const second = open();
  requests();
  second.close();
  second.close();
  await turn();
  say({ ...event, filename: "a.ts", id: 2 });
  say({ failed: true, id: 2 });
  assert.deepEqual(heard, []);
  assert.equal(errors, 1);
  assert.deepEqual(requests(), [{ id: 2, op: "remove" }]);
  assert.equal(child.kills, 0, "another scope still needs the process");
  assert.equal(WATCH_BROKER.current, current);

  scope.close();
  assert.deepEqual(requests(), [{ id: 1, op: "remove" }]);
  assert.equal(child.stdin.writableEnded, true);
  assert.equal(child.kills, 1);
  assert.equal(WATCH_BROKER.current, undefined);
}

const createTracker = (): TtscProjectMutationTracker => ({
  changes: new Set(),
  changesOmitted: false,
  close: () => undefined,
  failed: false,
  membershipChanged: false,
});

async function assertBrokeredTracker(): Promise<void> {
  const root = directoryOf({ "src/a.ts": "", "types/b.d.ts": "" });
  const src = path.join(root, "src");
  const types = path.join(root, "types");
  const { child, references, requests, say } = startBroker();
  const tracker = createTracker();
  let opened = false;
  const opening = registerBrokeredMutationTracker(
    tracker,
    [
      { directory: src, recursive: true },
      { directory: types, names: ["b.d.ts"] },
    ],
    false,
    {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      realpath: (location) => {
        // The helper reports the physical name, or the caller's own when the
        // directory has none to resolve.
        if (location === types) throw new Error("ENOENT");
        return path.join(location, "physical");
      },
    },
    { filters: { classify: (_directory, _file, type) => type as "change" } },
  ).then(() => (opened = true));
  assert.deepEqual(requests(), [
    {
      allEvents: false,
      locations: [
        { directory: path.join(src, "physical"), recursive: true },
        { directory: types, names: ["b.d.ts"] },
      ],
      id: 1,
      op: "add",
    },
  ]);
  await turn();
  assert.equal(opened, false, "it waits for the helper's answer");
  assert.deepEqual(references, [true], "a wait keeps the host alive");
  say({ id: 1, ready: true });
  await opening;
  assert.deepEqual(references, [true, false]);

  say({
    directory: path.join(src, "physical"),
    eventType: "change",
    filename: "a.ts",
    id: 1,
  });
  assert.deepEqual([...tracker.changes], [path.join(src, "a.ts")]);
  assert.equal(tracker.membershipChanged, false);
  say({ gap: true, id: 1 });
  assert.equal(tracker.unverified, true);

  // The drain is the helper's: its verdict names what it could not prove.
  const drained = tracker.drain!();
  assert.deepEqual(requests(), [{ id: 2, op: "drain" }]);
  assert.deepEqual(references, [true, false, true]);
  say({
    drained: true,
    id: 2,
    unproven: [{ directory: path.join(src, "physical"), id: 1 }],
  });
  assert.equal(await drained, true);
  assert.deepEqual([...(tracker.unproven ?? [])], [src]);
  assert.deepEqual(references, [true, false, true, false]);
  const proven = tracker.drain!();
  say({ drained: true, id: 3 });
  assert.equal(await proven, true);
  assert.equal(tracker.unproven, undefined);

  // A wait that ends beside an unanswered drain keeps the host alive for it.
  const unanswered = tracker.drain!();
  const beside = createTracker();
  const besideOpened = registerBrokeredMutationTracker(
    beside,
    [{ directory: types }],
    true,
    DEFAULT_FILESYSTEM_OPERATIONS,
  );
  say({ id: 5, ready: true });
  await besideOpened;
  assert.equal(references.at(-1), true);
  tracker.close();
  assert.equal(tracker.failed, true);
  assert.equal(beside.failed, false);
  assert.equal(child.kills, 0);
  child.emit("exit", 1, null);
  assert.equal(await unanswered, false, "a lost helper proves nothing");
  assert.equal(references.at(-1), false);
  assert.equal(beside.failed, true);

  // A system can refuse to start the helper, as macOS does with `EBADF` in a
  // process full of descriptors. The generation then goes on without a watch.
  WATCH_BROKER.current = undefined;
  const unstarted = createTracker();
  await registerBrokeredMutationTracker(
    unstarted,
    [{ directory: root, recursive: true }],
    false,
    DEFAULT_FILESYSTEM_OPERATIONS,
    {
      open: () =>
        getWatchBroker({
          execPath: "/supplied/node",
          fseventsBinding: () => null,
          platform: "win32",
          resolveBinary: () => BINARY,
          spawn: () => {
            throw Object.assign(new Error("spawn EBADF"), { code: "EBADF" });
          },
          warnMissingBinding: () => assert.fail("Windows needs no binding"),
        }) as never,
    },
  );
  assert.equal(unstarted.failed, true, "a helper that did not start");
  assert.equal(unstarted.drain, undefined);
  assert.equal(WATCH_BROKER.current, undefined);
}

async function assertBrokeredEndings(): Promise<void> {
  const root = directoryOf({ "a.ts": "" });
  const open = (timeout?: number) => {
    let failures = 0;
    const watch = openBrokeredWatch([{ directory: root }], {
      allEvents: true,
      drains: true,
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      sink: {
        event: () => undefined,
        failed: () => (failures += 1),
        gap: () => undefined,
        unattributed: () => undefined,
        unproven: () => undefined,
      },
      ...(timeout === undefined ? {} : { timeout }),
    });
    return { failures: () => failures, watch };
  };

  // A helper that never answers is given up, and its watch is failed.
  const silent = startBroker();
  const abandoned = open(1);
  await abandoned.watch.ready;
  assert.equal(abandoned.failures(), 1);
  assert.equal(silent.current.registrations.size, 0);
  assert.equal(silent.child.kills, 1);
  assert.equal(WATCH_BROKER.current, undefined);
  assert.deepEqual(silent.references, [true, false]);

  // Every step of a cleanup runs, and its first failure is the one reported.
  for (const [failing, reported] of [
    [["remove", "close", "kill"], /remove/],
    [["close", "kill"], /close/],
    [["kill"], /kill/],
    [[], undefined],
  ] as const) {
    const { child, current } = startBroker();
    const { failures, watch } = open();
    const steps: string[] = [];
    const step = (name: string): void => {
      steps.push(name);
      if ((failing as readonly string[]).includes(name)) throw new Error(name);
    };
    current.transport = {
      close: () => step("close"),
      reference: () => undefined,
      send: () => {
        step("remove");
        return true;
      },
    };
    Object.assign(child, { kill: () => step("kill") });
    if (reported === undefined) watch.close();
    else assert.throws(() => watch.close(), reported);
    assert.deepEqual(steps, ["remove", "close", "kill"]);
    assert.equal(WATCH_BROKER.current, undefined);
    await watch.ready;
    assert.equal(failures(), 0, "a close is no failure of the watch");
  }
}

async function assertLinuxScopes(): Promise<void> {
  const root = directoryOf({
    "node_modules/pkg/index.d.ts": "",
    "src/deep/a.ts": "",
  });
  const at = (...names: string[]) => path.join(root, ...names);
  const { requests, say } = startLinuxHelper();
  const heard: [string, string | null][] = [];
  let errors = 0;
  const listener = (type: string, file: string | null): void => {
    heard.push([type, file]);
  };
  const onError = (): void => {
    errors += 1;
  };

  // An observer scope watches what it admits, and rechecks once it hears.
  let deep = true;
  const scope = openRecursiveWatch(
    root,
    listener,
    onError,
    (directory) =>
      !directory.includes("node_modules") &&
      (deep || directory !== at("src", "deep")),
  );
  assert.deepEqual(requests(), [{ id: 1, op: "add", path: root }]);
  await say({ id: 1, ready: true });
  assert.deepEqual(requests(), [{ id: 2, op: "add", path: at("src") }]);
  await say({ id: 2, ready: true });
  assert.deepEqual(requests(), [{ id: 3, op: "add", path: at("src", "deep") }]);
  assert.deepEqual(heard, [], "one directory does not hear yet");
  await say({ id: 3, ready: true });
  assert.deepEqual(heard.splice(0), [["rename", null]]);
  await say({ id: 3, name: "a.ts", type: "change" });
  assert.deepEqual(heard.splice(0), [
    ["change", path.join("src", "deep", "a.ts")],
  ]);
  scope.prune!();
  assert.deepEqual(requests(), [], "every directory is still admitted");
  deep = false;
  scope.prune!();
  assert.deepEqual(requests(), [{ id: 3, op: "remove" }]);
  await say({ id: 3, name: "a.ts", type: "change" });
  assert.deepEqual(heard, []);
  scope.close();
  assert.deepEqual(requests(), [
    { id: 1, op: "remove" },
    { id: 2, op: "remove" },
  ]);
  scope.prune!();
  assert.deepEqual(requests(), []);

  // A scope the helper refuses fails once and asks for no recheck.
  const refused = openRecursiveWatch(root, listener, onError);
  assert.deepEqual(requests(), [{ id: 4, op: "add", path: root }]);
  await say({ error: "no space left on device", id: 4 });
  assert.equal(errors, 1);
  assert.deepEqual(heard, []);
  refused.close();

  // A single directory is watched alone, and a tree without a filter whole.
  const single = openDirectoryWatch(
    DEFAULT_FILESYSTEM_OPERATIONS,
    at("src"),
    listener,
    onError,
  );
  assert.deepEqual(requests(), [{ id: 5, op: "add", path: at("src") }]);
  await say({ id: 5, ready: true });
  assert.equal(await single.ready, true);
  assert.deepEqual(requests(), []);
  single.close();
  assert.deepEqual(requests(), [{ id: 5, op: "remove" }]);
  for (const [admit, watched] of [
    [undefined, ["node_modules", "src"]],
    [(directory) => directory === at("src"), ["src"]],
  ] as [((directory: string) => boolean) | undefined, string[]][]) {
    const tree = openDirectoryWatch(
      DEFAULT_FILESYSTEM_OPERATIONS,
      root,
      listener,
      onError,
      true,
      admit,
    );
    const [added] = requests() as { id: number }[];
    await say({ id: added!.id, ready: true });
    assert.deepEqual(
      (requests() as { path: string }[]).map((entry) => entry.path).sort(),
      watched.map((name) => at(name)),
    );
    tree.close();
    requests();
  }

  // A supplied watch gets the exact request, and a foreign view needs one.
  const handle = { close: () => undefined };
  let request: unknown[] = [];
  assert.equal(
    openDirectoryWatch(
      {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        platform: process.platform === "win32" ? "linux" : "win32",
        watch: (...args) => {
          request = args;
          return handle;
        },
      },
      root,
      listener,
      onError,
      true,
    ),
    handle,
  );
  assert.deepEqual(request, [root, listener, onError, true]);
  assert.throws(
    () =>
      openDirectoryWatch(
        {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          platform: process.platform === "win32" ? "linux" : "win32",
        },
        root,
        listener,
        onError,
      ),
    /requires its own watch capability/,
  );
  assert.deepEqual(requests(), []);
}

async function assertTrackers(): Promise<void> {
  const root = directoryOf({ "src/a.ts": "", "src/b.ts": "" });
  const input = path.join(root, "src", "a.ts");
  const create = {
    host: (filesystem: TtscTransformFilesystemOperations) =>
      createHostInputMutationTracker([input], filesystem, new Set([input])),
    project: (filesystem: TtscTransformFilesystemOperations) =>
      createProjectMutationTracker(
        [{ path: root, relevant: true, signature: "" }],
        new Set([input]),
        filesystem,
      ),
  };
  for (const name of ["host", "project"] as const) {
    let broken: () => void = assert.fail;
    let closed = 0;
    const supplied: TtscTransformFilesystemOperations = {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      watch: (_directory, _listener, onError) => {
        broken = onError;
        return { close: () => (closed += 1) };
      },
    };
    const tracker = await create[name](supplied);
    assert.equal(tracker.failed, false, name);
    assert.equal(tracker.contentAuthoritative, false, name);
    assert.equal(tracker.drain, undefined, `${name}: no helper to ask`);
    for (const [changed, overlaps] of [
      [input, true],
      [path.dirname(input), true],
      [path.join(root, "src", "b.ts"), false],
    ] as const)
      assert.equal(tracker.overlaps!(input, changed), overlaps, changed);
    broken();
    assert.equal(
      tracker.failed,
      true,
      `${name}: a broken watch proves nothing`,
    );
    tracker.close();
    tracker.close();
    assert.equal(closed, 1, `${name}: closed once`);
    const quiet = await create[name](supplied);
    quiet.close();
    assert.equal(quiet.failed, true, `${name}: a closed watch proves nothing`);

    const refused = await create[name]({
      ...supplied,
      watch: () => {
        throw new Error("EMFILE");
      },
    });
    assert.equal(refused.failed, true, `${name}: an unopened watch`);

    // Without a supplied watch, each asks the helper of the system it runs on.
    const broker = startBroker();
    const helper = startLinuxHelper();
    const opening = create[name](DEFAULT_FILESYSTEM_OPERATIONS);
    const asked = broker.requests() as { id: number }[];
    const askedLinux = helper.requests() as { id: number }[];
    const brokered =
      process.platform === "win32" || process.platform === "darwin";
    assert.deepEqual(
      [asked.length, askedLinux.length],
      brokered ? [1, 0] : [0, 1],
      name,
    );
    // Node destroys the request pipe of a process that ended.
    const { child } = brokered ? broker : helper;
    child.stdin.destroy();
    child.emit("exit", 1, null);
    const lost = await opening;
    assert.equal(lost.failed, true, `${name}: a helper lost while opening`);
    assert.equal(await lost.drain!(), false, `${name}: nothing to drain`);
    lost.close();
  }

  // A backend that refuses or never answers its opening fails the tracker.
  for (const [ready, failed] of [
    [[true, undefined], false],
    [[true, false], true],
    [[true, "silent"], true],
  ] as [(boolean | "silent" | undefined)[], boolean][]) {
    const tracker = createTracker();
    await settleOpenedDirectoryWatches(
      tracker,
      ready.map((answer) =>
        answer === undefined
          ? {}
          : {
              ready:
                answer === "silent"
                  ? new Promise<boolean>(() => undefined)
                  : Promise.resolve(answer),
            },
      ),
      DEFAULT_FILESYSTEM_OPERATIONS,
      ready[1] === "silent" ? 1 : undefined,
    );
    assert.equal(tracker.failed, failed, String(ready[1]));
  }
}
