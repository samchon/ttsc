import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { SharedWatchTopologyThread } from "../../../../../packages/ttsc/src/launcher/internal/watch/SharedWatchTopologyThread";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import { openWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/openWatchTopology";
import { runWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/runWatch";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredOwnerThread } from "../../internal/AuthoredOwnerThread";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

type Edges = NonNullable<Parameters<typeof runWatch>[3]>;
type Build = (
  change: ResidentCheckWatchChange,
) => Partial<TtscBuildResult> | Promise<Partial<TtscBuildResult>>;

/**
 * Verifies the whole watch from its first build to its end: which changes start
 * a build, how often, what the build is told, what is printed in which order,
 * and with which status the watch ends.
 *
 * The loop, the topology, its port and the workspace watch are the real ones.
 * File events, builds, signals and the parent's channel are supplied, so every
 * order they can arrive in is authored. A step ends when the watch answers the
 * parent's settle request, which also says how many builds there were.
 *
 * 1. The first build is told nothing, answers the membership without a listing,
 *    and its marker follows its diagnostics.
 * 2. One edit starts one build naming it; several within one batch start one.
 * 3. A source created and a member edited while a build runs start exactly one
 *    more build, and the created one is heard afterwards. So does one created
 *    during the first build, whether or not that build still read it.
 * 4. A failed build keeps the watch, and so does a throwing one, whose changes are
 *    not lost: the next build selects everything again.
 * 5. An edited, a deleted and a recreated config each select everything again.
 * 6. A delegated project's change alone is told as such.
 * 7. A watcher the system ends is reported and opened again: what was written
 *    meanwhile and what follows start a build, which is not told its changes
 *    are complete. One that ends again at once is opened with the next build.
 * 8. Every way to stop closes each owner once, waits for the running build, prints
 *    no marker for it, hears no more events, and reports the status of the last
 *    completed build. Until then only another interrupt could end the process.
 * 9. A dead topology, a failing delegated watch and a failing close end the watch
 *    as a failure, with the cause. So does output that cannot be written, while
 *    output whose reader is gone ends it as a signal does.
 * 10. A single-file watch and a check-only watch pass on what they were asked, and
 *     an import either kind of build left unresolved is followed.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the builds it starts, their change records, the ordered output, the replies and the exit status are observed.
 * @evidence contracts/testing.md#independent-expectations Each expected change record and build count is written beside the edit that causes it, and the settle reply counts builds independently of the supplied session.
 * @evidence contracts/testing.md#distinguishing-cases Edits before, during and after builds, failures and throws, config transitions, and each way of ending have rows of their own.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_builds_each_change_once_until_it_is_stopped(): Promise<void> {
  // A source written within the file-time slack of a build's start may have
  // moved after the build read it, and rightly requests another build. The
  // projects therefore age together before the first of them is watched.
  projects.push(...Array.from({ length: 32 }, prepare));
  for (const root of projects) await waitPastFileTimeSlack(root);
  await verifyBuilds();
  await verifyFirstBuild();
  await verifyConfigTransitions();
  await verifyEnds();
  await verifyFailures();
  await verifyRequests();
  assert.deepEqual(projects, [], "every project was watched");
}

/** Aged projects, each for one watch. */
const projects: string[] = [];

/** Write one project and return its folder. */
function prepare(): string {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-loop-"));
  fs.mkdirSync(path.join(root, "src"));
  for (const file of ["main.ts", "peer.ts"])
    fs.writeFileSync(path.join(root, "src", file), "export {};\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  return root;
}

async function verifyBuilds(): Promise<void> {
  const watch = open();
  const { at, builds, output } = watch;
  try {
    // 1.
    watch.next(() => ({ stderr: "a warning\n", stdout: "a note\n" }));
    assert.equal(await watch.settle(), 1);
    assert.deepEqual(builds.splice(0), [{}]);
    assert.equal(watch.listings(), 0, "the build answers the membership");
    assert.deepEqual(output.splice(0), [
      "[ttsc] watching .\n",
      "\x1bc",
      "[ttsc] rebuilding\n",
      "a note\n",
      "a warning\n",
      "[ttsc] watch build complete\n",
    ]);

    // 2.
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 2);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("main.ts")], complete: true },
    ]);
    watch.edit("peer.ts");
    watch.edit("main.ts");
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 3);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("main.ts"), at("peer.ts")], complete: true },
    ]);
    // An event without an edit, as a read produces it.
    watch.deliver(at("main.ts"), "change");
    assert.equal(await watch.settle(), 3);

    // 3. The build read its sources before they moved.
    watch.next(() => {
      const programFiles = watch.members();
      watch.edit("peer.ts");
      fs.writeFileSync(at("added.ts"), "export const added = 1;\n");
      watch.deliver(at("added.ts"), "rename");
      return { programFiles };
    });
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 5, "one more build, and no third");
    assert.deepEqual(builds.splice(0).slice(1), [
      {
        changed: [at("added.ts"), at("peer.ts")],
        complete: true,
        invalidate: true,
      },
    ]);
    watch.edit("added.ts");
    assert.equal(await watch.settle(), 6);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("added.ts")], complete: true },
    ]);
    fs.rmSync(at("added.ts"));
    watch.deliver(at("added.ts"), "rename");
    assert.equal(await watch.settle(), 7);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("added.ts")], complete: true, invalidate: true },
    ]);
    output.length = 0;

    // 4.
    watch.next(() => ({ status: 1, stdout: "main.ts: error\n" }));
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 8);
    assert.deepEqual(output.splice(0).slice(2), [
      "main.ts: error\n",
      "[ttsc] watch build failed\n",
    ]);
    watch.next(() => {
      throw new Error("the plugin does not build");
    });
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 9);
    assert.deepEqual(output.splice(0).slice(2), [
      "the plugin does not build\n",
      "[ttsc] watch build failed\n",
    ]);
    builds.length = 0;
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 10);
    assert.deepEqual(builds.splice(0), [{ reload: true }]);
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 11);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("peer.ts")], complete: true },
    ]);

    // 6. The two later changes arrive during a build. Outside one, a machine that
    // stalls between them would rightly build each.
    watch.next(() => {
      watch.delegate.onChange();
      watch.edit("main.ts");
      return {};
    });
    watch.delegate.onChange();
    assert.equal(await watch.settle(), 13);
    assert.deepEqual(builds.splice(0), [
      { delegated: true },
      { changed: [at("main.ts")], complete: true },
    ]);

    // 7.
    watch.fail(new Error("too many files"));
    assert.equal(await watch.settle(), 13);
    assert.match(
      watch.errors.splice(0).join(""),
      /^\[ttsc\] watch error on \S+: too many files\n/,
    );
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 14);
    assert.deepEqual(builds.splice(0), [{ changed: [at("main.ts")] }]);
    // Written while nothing listened, and then heard by the watcher opened again.
    watch.fail(new Error("ended"));
    fs.writeFileSync(at("peer.ts"), "export const silent = 1;\n");
    assert.equal(await watch.settle(), 15);
    assert.deepEqual(builds.splice(0), [{ changed: [at("peer.ts")] }]);
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 16);
    assert.deepEqual(builds.splice(0), [{ changed: [at("peer.ts")] }]);
    // One that ends again without an event waits for the next build.
    for (const _ of [1, 2]) {
      watch.fail(new Error("ended"));
      assert.equal(await watch.settle(), 16);
    }
    assert.throws(() => watch.deliver(at("main.ts"), "change"), /observes/);
    watch.delegate.onChange();
    assert.equal(await watch.settle(), 17);
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 18);
    assert.deepEqual(builds.splice(0).at(-1), { changed: [at("main.ts")] });
    assert.equal(watch.errors.splice(0).length, 3);
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);
}

/** 3, before anything listed the project. */
async function verifyFirstBuild(): Promise<void> {
  for (const read of [false, true]) {
    const watch = open();
    try {
      watch.next(() => {
        const before = watch.members();
        fs.writeFileSync(watch.at("added.ts"), "export const added = 1;\n");
        watch.deliver(watch.at("added.ts"), "rename");
        return { programFiles: read ? watch.members() : before };
      });
      assert.equal(await watch.settle(), 2, "one more build, and no third");
      watch.edit("added.ts");
      assert.equal(await watch.settle(), 3);
      assert.deepEqual(watch.builds.at(-1), {
        changed: [watch.at("added.ts")],
        complete: true,
      });
    } finally {
      await watch.stop();
    }
  }
}

/** 5. */
async function verifyConfigTransitions(): Promise<void> {
  const watch = open();
  try {
    await watch.settle();
    const text = fs.readFileSync(watch.config, "utf8");
    for (const [name, event, move] of [
      [
        "edited",
        "change",
        () => fs.writeFileSync(watch.config, text.replace("{", "{ ")),
      ],
      ["deleted", "rename", () => fs.rmSync(watch.config)],
      ["recreated", "rename", () => fs.writeFileSync(watch.config, text)],
      [
        "edited again",
        "change",
        () => fs.writeFileSync(watch.config, text.replace("{", "{  ")),
      ],
    ] as const) {
      watch.builds.length = 0;
      if (name === "deleted")
        watch.next(() => {
          throw new Error("no config");
        });
      const before = await watch.settle();
      move();
      watch.deliver(watch.config, event);
      assert.ok((await watch.settle()) > before, `${name} builds`);
      assert.deepEqual(watch.builds[0], { reload: true }, name);
    }
    watch.builds.length = 0;
    watch.edit("main.ts");
    await watch.settle();
    assert.deepEqual(watch.builds.at(-1)!.changed, [watch.at("main.ts")]);
  } finally {
    await watch.stop();
  }
}

/** 8. */
async function verifyEnds(): Promise<void> {
  for (const [name, end] of [
    ["SIGINT", (watch) => watch.signal("SIGINT")],
    ["SIGTERM", (watch) => watch.signal("SIGTERM")],
    // A closed terminal or console window, and Ctrl+Break on Windows.
    ["SIGHUP", (watch) => watch.signal("SIGHUP")],
    ["SIGBREAK", (watch) => watch.signal("SIGBREAK")],
    ["disconnect", (watch) => watch.host.emit("disconnect")],
    [
      "stop",
      (watch) =>
        watch.host.emit("message", { id: "end", type: "ttsc.watch.stop" }),
    ],
  ] as [string, (watch: ReturnType<typeof open>) => void][]) {
    // Idle, after a failed build.
    const idle = open();
    idle.next(() => ({ status: 3 }));
    await idle.settle();
    for (const message of [
      undefined,
      null,
      "ttsc.watch.stop",
      { type: "ttsc.watch.stop" },
      { id: "", type: "ttsc.watch.stop" },
      { id: 1, type: "ttsc.watch.stop" },
      { id: "x", type: "other" },
    ])
      idle.host.emit("message", message);
    assert.equal(await idle.settle(), 1, "no other message ends the watch");
    end(idle);
    end(idle);
    await idle.ended;
    assert.equal(idle.host.exitCode, 3, name);
    assert.deepEqual(idle.closed, ["session"], name);
    assert.deepEqual(idle.held(), [], "signals are released");
    assert.equal(idle.active(), 0, "no watcher stays");
    assert.deepEqual(
      [idle.host.listenerCount("message"), idle.host.connected],
      [0, false],
    );
    assert.deepEqual(
      idle.sent.filter(({ type }) => type === "ttsc.watch.stopped"),
      name === "stop"
        ? [{ id: "end", status: 3, type: "ttsc.watch.stopped" }]
        : [],
    );
    assert.deepEqual(idle.errors, []);

    // During a build, whose host the stop ends, or which still completes. How it
    // ends matters to a signal and to the parent's request, not to which signal.
    for (const outcome of name === "SIGINT" || name === "stop"
      ? ["refused", "completed"]
      : ["refused"]) {
      const busy = open();
      let release!: () => void;
      const running = new Promise<void>((resolve) => (release = resolve));
      const started = new Promise<void>((resolve) =>
        busy.next(async () => {
          resolve();
          await running;
          if (outcome === "refused") throw new Error("the host was stopped");
          return { status: 4, stdout: "late\n" };
        }),
      );
      await started;
      busy.output.length = 0;
      const retired = new Promise<void>((resolve) =>
        busy.thread.once("exit", () => resolve()),
      );
      end(busy);
      let over = false;
      void busy.ended.then(() => (over = true));
      // Once the topology's thread has ended, only the build is left.
      await retired;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(over, false, `${name} waits for the running build`);
      // Another interrupt ends the process; a terminal that closes may send its
      // signal twice, which must not.
      assert.deepEqual(busy.held(), ["SIGTERM", "SIGHUP"], name);
      for (const signal of busy.held()) busy.signal(signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(over, false, `${name} is not cut by another signal`);
      release();
      await busy.ended;
      assert.deepEqual(busy.held(), [], "signals are released at last");
      assert.equal(
        busy.sent.filter(({ type }) => type === "ttsc.watch.stopped").length,
        name === "stop" ? 1 : 0,
      );
      assert.deepEqual(
        [busy.host.exitCode, busy.output, busy.errors, busy.builds.length],
        [0, [], [], 1],
        `${name} during a build is no failure`,
      );
      if (name === "stop")
        assert.equal(busy.sent.at(-1)!.status, null, "no build completed");
    }
  }
}

/** 9. */
async function verifyFailures(): Promise<void> {
  for (const [name, fail, message] of [
    [
      "topology",
      (watch) => watch.thread.emit("error", new Error("out of memory")),
      /^out of memory\n/,
    ],
    [
      "topology exit",
      (watch) => watch.thread.emit("exit", 7),
      /^ttsc: watch topology worker exited with code 7\n/,
    ],
    [
      "delegated watch",
      (watch) => watch.delegate.onFailure(new Error("no delegated watch")),
      /^no delegated watch\n$/,
    ],
    [
      "close",
      (watch) => {
        watch.refuseClose(new Error("still running"));
        watch.signal("SIGINT");
      },
      /^ttsc: watch shutdown failed: still running\n$/,
    ],
  ] as [string, (watch: ReturnType<typeof open>) => void, RegExp][]) {
    const watch = open();
    await watch.settle();
    fail(watch);
    await watch.ended;
    assert.equal(watch.host.exitCode, 2, name);
    assert.match(watch.errors.join(""), message, name);
    assert.deepEqual(watch.closed, ["session"], name);
    assert.deepEqual(watch.held(), [], name);
  }

  // Output fails after its write returned, on the stream itself.
  for (const [code, status, told] of [
    ["EIO", 3, ""],
    ["EPIPE", 3, ""],
    ["ENOSPC", 2, "write ENOSPC\n"],
  ] as const)
    for (const stream of ["stdout", "stderr"] as const) {
      const watch = open();
      watch.next(() => ({ status: code === "ENOSPC" ? 0 : 3 }));
      await watch.settle();
      const failure = Object.assign(new Error(`write ${code}`), { code });
      const refuse = (): boolean => watch.host[stream].emit("error", failure);
      refuse();
      refuse();
      await watch.ended;
      const name = `${code} on ${stream}`;
      assert.equal(watch.host.exitCode, status, name);
      assert.equal(watch.errors.join(""), told, name);
      assert.deepEqual(watch.closed, ["session"], name);
      refuse();
      assert.equal(watch.errors.join(""), told, `${name}, after the end`);
    }
}

/** 10. */
async function verifyRequests(): Promise<void> {
  const file = open(["src/main.ts", "--preserveWatchOutput"]);
  try {
    assert.equal(await file.settle(), 1);
    assert.deepEqual(file.files, [["src/main.ts"]]);
    assert.equal(file.listings(), 0, "its Program answers the membership");
    assert.ok(!file.output.includes("\x1bc"), "the screen is kept");
    file.edit("main.ts");
    assert.equal(await file.settle(), 2);
    assert.deepEqual([file.files.length, file.builds.length], [2, 0]);
    assert.equal(file.located(), 0);
    file.next(unresolved);
    file.edit("main.ts");
    assert.equal(await file.settle(), 3);
    assert.equal(file.located(), 1, "a failed build's import is waited for");
  } finally {
    await file.stop();
  }
  assert.deepEqual(file.closed, [], "it has no session");

  const project = open();
  try {
    project.next(unresolved);
    await project.settle();
    assert.equal(project.located(), 1, "a project's import is waited for");
  } finally {
    await project.stop();
  }

  for (const checkOnly of [true, false]) {
    const watch = open([], checkOnly);
    try {
      await watch.settle();
      assert.deepEqual(watch.emits, [checkOnly ? false : undefined]);
    } finally {
      await watch.stop();
    }
  }
}

/** A build that found no file for one import. */
const unresolved: Build = () => ({
  diagnostics: [
    { category: "error", code: 2307, file: null, messageText: "missing" },
  ],
  status: 2,
});

/** Start one watch whose events, builds and process are the test's. */
function open(argv: string[] = [], checkOnly = false) {
  const root = projects.shift();
  assert.ok(root, "an aged project is left");
  const source = path.join(root, "src");
  const at = (file: string) => path.join(source, file);
  const config = path.join(root, "tsconfig.json");
  const members = () =>
    fs
      .readdirSync(source)
      .sort()
      .map((file) => at(file));

  // The process: its channel to the parent, its streams and its signals.
  const output: string[] = [];
  const errors: string[] = [];
  const sent: Record<string, unknown>[] = [];
  const replies = new EventEmitter();
  let leaving = false;
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const host = Object.assign(new EventEmitter(), {
    connected: true,
    disconnect: (): void => {
      if (leaving) errors.push("the channel closed on the stop reply\n");
      host.connected = false;
      end();
    },
    env: {},
    exitCode: undefined as number | undefined,
    send: (
      message: Record<string, unknown>,
      done: (error: null) => void,
    ): boolean => {
      sent.push(message);
      if (message.type === "ttsc.watch.stopped") {
        // It has left only once the channel says so.
        leaving = true;
        setImmediate(() => {
          leaving = false;
          done(null);
        });
      } else done(null);
      replies.emit(String(message.id), message);
      return true;
    },
    stderr: Object.assign(new EventEmitter(), {
      write: (text: string) => errors.push(text),
    }),
    stdout: Object.assign(new EventEmitter(), {
      write: (text: string) =>
        output.push(text.replace(/(rebuilding) at .*/, "$1")),
    }),
  });
  const signals = new Map<string, () => void>();

  // The topology, on this thread and over recorded watchers.
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const failing = new Map<(error: Error) => void, () => boolean>();
  let listings = 0;
  let located = 0;
  const create = (
    options: WatchTopologyWorkerProtocol.Options,
    callbacks: ConstructorParameters<typeof WatchTopology>[1],
  ) =>
    new WatchTopology(
      options,
      callbacks,
      (location, recursive, listener) => {
        const watcher = recorder.openDirectoryWatch(
          location,
          recursive,
          listener,
        );
        const recorded = recorder.watchers.at(-1)!;
        return {
          close: () => watcher.close(),
          on: (_event, handler) =>
            failing.set(
              handler,
              () =>
                recorded.active &&
                (location === source || (recursive && location === root)),
            ),
        };
      },
      recorder.openFileWatch,
      fs.readdirSync,
      () => {
        ++listings;
        return members();
      },
      undefined,
      undefined,
      async () => {
        ++listings;
        return members();
      },
      async () => {
        ++located;
        return { files: members(), places: [] };
      },
    );
  const thread = Object.assign(new EventEmitter(), {
    postMessage: (opening: WatchTopologyWorkerProtocol.Opening): void => {
      if ("retire" in opening) setImmediate(() => thread.emit("exit", 0));
      else openWatchTopology(opening.options, opening.port, create);
    },
    terminate: async (): Promise<number> => {
      setImmediate(() => thread.emit("exit", 1));
      return 1;
    },
  });
  const shared = new SharedWatchTopologyThread(
    () => thread as unknown as Worker,
  );

  // The builds.
  const builds: ResidentCheckWatchChange[] = [];
  const emits: unknown[] = [];
  const files: (readonly string[])[] = [];
  const closed: string[] = [];
  let planned: Build | undefined;
  let refusal: Error | undefined;
  const build = async (
    change: ResidentCheckWatchChange,
  ): Promise<TtscBuildResult> => {
    // A build that finds no plan yet still lets its caller author one.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const plan = planned;
    planned = undefined;
    return {
      diagnostics: [],
      programFiles: members(),
      status: 0,
      stderr: "",
      stdout: "",
      ...(await plan?.(change)),
    };
  };
  let delegate!: ConstructorParameters<typeof WorkspaceProjectWatch>[1];
  const edges: Edges = {
    hold: (signal, listener) => {
      signals.set(signal, listener);
      return () => void signals.delete(signal);
    },
    host: host as unknown as Edges["host"],
    pool: () =>
      new ResidentCheckProcessPool(
        undefined,
        () => new AuthoredOwnerThread().worker,
      ),
    session: () => ({
      close: async () => {
        closed.push("session");
        if (refusal !== undefined) throw refusal;
      },
      membership: async () => "unknown",
      run: async (request, change = {}) => {
        builds.push(change);
        emits.push(request.emit);
        return build(change);
      },
    }),
    topology: (options, callbacks) =>
      new AsyncWatchTopology(options, callbacks, shared.connect),
    workspace: (options, callbacks) => {
      delegate = callbacks;
      return new WorkspaceProjectWatch(options, callbacks);
    },
  };
  assert.equal(
    runWatch(
      parseTtscBuildArgs(["--cwd", root, "--watch", ...argv]),
      checkOnly,
      async (request) => {
        files.push(request.files);
        const { diagnostics, programFiles, status } = await build({});
        request.onProgramFiles?.(programFiles!, diagnostics);
        // The single-file emit throws for a failed build.
        if (status !== 0) throw new Error(`exited ${status}`);
        return status;
      },
      edges,
    ),
    0,
  );

  const deliver = (file: string, event: string) =>
    deliverWatchEvent(recorder.watchers, file, event);
  let questions = 0;
  let edits = 0;
  return {
    active: () => recorder.watchers.filter(({ active }) => active).length,
    at,
    builds,
    closed,
    config,
    delegate,
    deliver,
    /** Write other bytes to a source and announce it. */
    edit: (file: string) => {
      fs.writeFileSync(at(file), `export const edit = ${++edits};\n`);
      deliver(at(file), "change");
    },
    emits,
    ended,
    errors,
    /** Report an error on the watcher of the sources. */
    fail: (error: Error) => {
      const ended = [...failing].filter(([, hears]) => hears());
      assert.equal(ended.length, 1, "one watcher hears the sources");
      for (const [handler] of ended) handler(error);
    },
    files,
    held: () => [...signals.keys()],
    host,
    listings: () => listings,
    /** How often the compiler was asked where an import is looked for. */
    located: () => located,
    members,
    /** Author the next build. */
    next: (plan: Build) => (planned = plan),
    output,
    refuseClose: (error: Error) => (refusal = error),
    sent,
    /** Wait until nothing is left to do; answers the builds so far. */
    settle: async (): Promise<number> => {
      const id = `settle-${++questions}`;
      const reply = new Promise<{ builds: number; type: string }>((resolve) =>
        replies.once(id, resolve),
      );
      host.emit("message", { id, type: "ttsc.watch.settle" });
      const { builds: count, type } = await reply;
      assert.equal(type, "ttsc.watch.settled");
      return count;
    },
    signal: (name: string) => signals.get(name)?.(),
    stop: async () => {
      signals.get("SIGINT")?.();
      await ended;
    },
    thread,
  };
}
