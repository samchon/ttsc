import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { ResidentCheckProcessPool } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckWatchChange } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { parseTtscBuildArgs } from "../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import { AsyncWatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { SharedWatchTopologyThread } from "../../../../packages/ttsc/src/launcher/internal/watch/SharedWatchTopologyThread";
import { WatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import { openWatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/openWatchTopology";
import { runWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/runWatch";
import { watchDirectoryThroughFsWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import type { TtscBuildResult } from "../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../utils/src/TestProject";
import type { AuthoredCaselessDisk } from "./AuthoredCaselessDisk";
import { AuthoredOwnerThread } from "./AuthoredOwnerThread";
import { waitPastFileTimeSlack } from "./waitPastFileTimeSlack";

/**
 * A whole watch whose surroundings the test authors.
 *
 * The loop, the topology, its port and the workspace watch are the real ones.
 * File events, builds, signals, the wait of a batch and the parent's channel
 * are supplied, so every order they can arrive in is authored. A step ends when
 * the watch answers the parent's settle request, which also says how many
 * builds there were.
 */
export namespace AuthoredWatchLoop {
  /** One opened watch. */
  export type Watch = ReturnType<typeof open>;

  /** What one build answers, and what it does while it runs. */
  export type Build = (
    change: ResidentCheckWatchChange,
  ) => Partial<TtscBuildResult> | Promise<Partial<TtscBuildResult>>;

  type Edges = NonNullable<Parameters<typeof runWatch>[3]>;

  /**
   * Write projects of two sources, each for one watch.
   *
   * A source written within the file-time slack of a build's start may have
   * moved after the build read it, and rightly requests another build. The
   * projects therefore age together before the first of them is watched.
   */
  export async function projects(count: number): Promise<string[]> {
    const roots = Array.from({ length: count }, () => {
      const root = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-watch-loop-"),
      );
      fs.mkdirSync(path.join(root, "src"));
      for (const file of ["main.ts", "peer.ts"])
        fs.writeFileSync(path.join(root, "src", file), "export {};\n");
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
      );
      return root;
    });
    await waitPastFileTimeSlack(roots[0]!);
    return roots;
  }

  /** What a test supplies in place of the loop's own disk and builds. */
  export type Surroundings = {
    /** The disk the topology and the builds see. */
    disk?: AuthoredCaselessDisk;
    /**
     * Holds the builds that the topology leaves to later. Without it the clock
     * asks for them.
     */
    later?: ConstructorParameters<typeof AsyncWatchTopology>[3];
    /**
     * When a file was written again with the same bytes. The watch takes one
     * within a second of a build for a part of it. Without this the file's own
     * time decides, and with it how long the test itself took.
     */
    rewrites?: "after the build";
    /** Parts of the project's session, such as those of real hosts. */
    session?: Partial<ReturnType<Edges["session"]>>;
  };

  /** Start one watch whose events, builds and process are the test's. */
  export function open(
    root: string,
    argv: string[] = [],
    checkOnly: boolean = false,
    backend?: ConstructorParameters<typeof WatchTopology>[10],
    { disk, later, rewrites, session }: Surroundings = {},
  ) {
    const source = path.join(root, "src");
    const at = (file: string) => path.join(source, file);
    const members = (directory: string = source): string[] =>
      (disk?.names(directory) ?? fs.readdirSync(directory))
        .sort()
        .map((name) => path.join(directory, name))
        .flatMap((location) =>
          // The compiler also lists what lies behind a linked folder.
          fs.statSync(location, { throwIfNoEntry: false })?.isDirectory()
            ? members(location)
            : [location],
        );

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
    let comparisons = 0;
    /** The real topology, whose whole comparisons are counted. */
    class CountedTopology extends WatchTopology {
      public override compareInputs(): Promise<boolean> {
        ++comparisons;
        return super.compareInputs();
      }
    }
    const create = (
      options: WatchTopologyWorkerProtocol.Options,
      callbacks: ConstructorParameters<typeof WatchTopology>[1],
    ) =>
      new CountedTopology(
        options,
        rewrites === undefined
          ? callbacks
          : {
              ...callbacks,
              onRewrite: (change) => callbacks.onRewrite?.(change, Infinity),
            },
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
                  (recursive ? location === root : location === source),
              ),
          };
        },
        recorder.openFileWatch,
        disk?.readDirectory ?? fs.readdirSync,
        () => {
          ++listings;
          return members();
        },
        disk?.policy,
        disk?.snapshots,
        async () => {
          ++listings;
          return members();
        },
        async () => {
          ++located;
          return { files: members(), places: [] };
        },
        backend,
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
    const told: string[] = [];
    const connect: typeof shared.connect = (selected) => {
      const endpoint = shared.connect(selected);
      // It listens first, so the build is the one the change is compared with.
      endpoint.on("message", (reply) => {
        if (!("event" in reply)) return;
        if (reply.event !== "input" && reply.event !== "rewrite") return;
        const { change, changedAt, seenAt } = reply;
        const build = topology["build"];
        told.push(
          JSON.stringify({
            file: change.path,
            changedAt,
            seenAt,
            toldAt: Date.now(),
            build,
            afterItsEnd:
              changedAt === undefined || build?.endedAt === undefined
                ? undefined
                : Math.min(changedAt, seenAt ?? changedAt) - build.endedAt,
          }),
        );
      });
      return endpoint;
    };

    // The builds.
    const builds: ResidentCheckWatchChange[] = [];
    const emits: unknown[] = [];
    const files: (readonly string[])[] = [];
    const closed: string[] = [];
    let planned: Build | undefined;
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
    let topology!: AsyncWatchTopology;
    let clock = 0;
    const edges: Edges = {
      // Only the requested timer advances the clock. Drain the notifications
      // before its callback so a slow machine cannot split a batch.
      delay: (start, milliseconds) =>
        setTimeout(() => {
          clock += milliseconds;
          void topology.whenIdle().then(start, () => {
            // The watch closed, or its thread was lost.
          });
        }, 0),
      hold: (signal, listener) => {
        signals.set(signal, listener);
        return () => void signals.delete(signal);
      },
      host: host as unknown as Edges["host"],
      now: () => clock,
      pool: () =>
        new ResidentCheckProcessPool(
          undefined,
          () => new AuthoredOwnerThread().worker,
        ),
      session: () => ({
        close: async () => void closed.push("session"),
        judgeRewrite: async () => "same",
        membership: async () => "unknown",
        unresolvedLookups: async () => undefined,
        run: async (request, change = {}) => {
          builds.push(change);
          emits.push(request.emit);
          return build(change);
        },
        ...session,
      }),
      topology: (options, callbacks) =>
        (topology = new AsyncWatchTopology(
          options,
          callbacks,
          connect,
          later,
        )),
      waited: () => 0,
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
      /** How many watchers are open. */
      active: () => recorder.watchers.filter(({ active }) => active).length,
      at,
      /** What each build of the project was told. */
      builds,
      closed,
      /** How often every input was compared because a watch was missing. */
      comparisons: () => comparisons,
      config: path.join(root, "tsconfig.json"),
      /** The callbacks of the delegated projects' watch. */
      delegate,
      deliver,
      /** Write other bytes to a source and announce it. */
      edit: (file: string) => {
        fs.writeFileSync(at(file), `export const edit = ${++edits};\n`);
        deliver(at(file), "change");
      },
      /** What each build of the project was told about emitting. */
      emits,
      ended,
      errors,
      /** Report an error on the watcher of the sources. */
      fail: (error: Error) => {
        const ended = [...failing].filter(([, hears]) => hears());
        assert.equal(ended.length, 1, "one watcher hears the sources");
        for (const [handler] of ended) handler(error);
      },
      /** The files each build of single files was asked for. */
      files,
      /** The signals the watch holds. */
      held: () => [...signals.keys()],
      host,
      listings: () => listings,
      /** How often the compiler was asked where an import is looked for. */
      located: () => located,
      members,
      /** Author the next build. */
      next: (plan: Build) => (planned = plan),
      output,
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
      /**
       * Each change the launcher heard of, with the times it decides by and the
       * build it compares them with. A case that counts builds reports them when
       * the count is wrong.
       */
      told,
    };
  }
}
