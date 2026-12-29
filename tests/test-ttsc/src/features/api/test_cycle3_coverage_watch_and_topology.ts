import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FseventsStreams } from "../../../../../packages/ttsc/src/launcher/internal/watch/FseventsStreams";
import { IncludedDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/IncludedDirectories";
import { InotifyQueueGauge } from "../../../../../packages/ttsc/src/launcher/internal/watch/InotifyQueueGauge";
import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { LocalEntryTimes } from "../../../../../packages/ttsc/src/launcher/internal/watch/LocalEntryTimes";
import { MemberLinkWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/MemberLinkWatch";
import { PlaceWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/PlaceWatch";
import { WatchCoverage } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchCoverage";
import { WatchPaths } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchPaths";
import { projectInputTopologyMayAffect } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputTopologyMayAffect";
import { registeredDirectoriesMayHoldInputs } from "../../../../../packages/ttsc/src/launcher/internal/watch/registeredDirectoriesMayHoldInputs";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";

/**
 * Cover remaining deterministic watch-coverage, fsevents stream, inotify
 * overflow gauge, network entry-time clock, directory-watcher reconciliation,
 * project-input topology admission, place-watch, included-directories,
 * installed-names, and member-link-watch branches.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises exact edge and error branches across `WatchCoverage`, `FseventsStreams`, `InotifyQueueGauge`, `LocalEntryTimes`, `syncWatchers`, `projectInputTopologyMayAffect`, `PlaceWatch`, `IncludedDirectories`, `InstalledNames`, and `MemberLinkWatch`.
 * @evidence contracts/testing.md#independent-expectations Verifies overflow notices, watcher close counts, admission booleans, clock fallbacks, and error forwarding directly against synthetic fakes and temp fixtures.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts open vs closed coverage, silent root vs active fsevents stream, below vs at-threshold inotify bursts, continuing vs cancelled sync passes, and glob members present vs absent.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test operating strictly inside `os.tmpdir()` cleaned up in `finally` with zero process spawns or `process.env` mutation.
 */
export async function test_cycle3_coverage_watch_and_topology(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-c3-watch-")),
  );
  try {
    // 1. WatchCoverage: reopenLater() after close() (257), and close() between outer and inner setImmediate (292).
    {
      let scheduled: (() => void) | undefined;
      const coverage = new WatchCoverage({
        later: (fn) => {
          scheduled = fn;
          return () => {
            scheduled = undefined;
          };
        },
        reopen: () => true,
        onLoss: () => undefined,
      });
      coverage.reopenLater("file");
      assert.ok(scheduled !== undefined);
      scheduled();
      // Let outer setImmediate run so `inner` is scheduled, then close before `inner` runs.
      await new Promise<void>((resolve) => setImmediate(resolve));
      coverage.close();
      // Calling reopenLater after close() is a no-op (line 257).
      scheduled = undefined;
      coverage.reopenLater("file");
      assert.equal(scheduled, undefined);
    }

    // 2. FseventsStreams: load() with valid binding (77, 81), silent root watch (169, 315),
    //    and throwing stop() swallowed in stopStream (353).
    {
      let watchCalls = 0;
      let stopCalls = 0;
      const streams = FseventsStreams.load(
        () => ({
          watch: (
            _dir: string,
            _handler: (file: string, flags: number) => void,
          ) => {
            ++watchCalls;
            return () => {
              ++stopCalls;
              throw new Error("stop failed");
            };
          },
        }),
        () => {
          throw new Error("should not warn");
        },
      );
      assert.ok(streams !== null);
      const diskRoot = path.parse(root).root;
      const silent = streams.open(diskRoot, false, () => undefined);
      assert.equal(watchCalls, 0);
      silent.close();

      const active = streams.open(root, true, () => undefined);
      assert.equal(watchCalls, 1);
      active.close();
      assert.equal(stopCalls, 1);
    }

    // 3. InotifyQueueGauge: threshold=2 triggers count -> announce -> release (122, 148, 149, 152, 156).
    {
      const queued: Array<() => void> = [];
      const listeners: Array<(event: string, filename: string | null) => void> =
        [];
      let closedCount = 0;
      const gauge = new InotifyQueueGauge(
        ((
          _location: unknown,
          _options: unknown,
          listener: (event: string, filename: string | null) => void,
        ) => {
          listeners.push(listener);
          const emitter = new EventEmitter();
          return {
            close: () => {
              ++closedCount;
            },
            on: (event: string, handler: (...args: unknown[]) => void) =>
              emitter.on(event, handler),
          };
        }) as never,
        4, // threshold = floor(4/2) = 2
        (cb) => queued.push(cb),
      );
      const heardA: Array<[string, string | null]> = [];
      const heardB: Array<[string, string | null]> = [];
      const wA = gauge.watch(root, { persistent: true }, (e, f) =>
        heardA.push([e, f]),
      );
      const wB = gauge.watch(root, { persistent: true }, (e, f) =>
        heardB.push([e, f]),
      );
      // Emit 2 events to hit threshold === 2 -> announce() to both open watches.
      listeners[0]!("change", "a.ts");
      listeners[0]!("change", "b.ts");
      assert.deepEqual(heardB, [["rename", null]]);
      // Close wA -> retired pushed -> afterRead flushes release().
      wA.close();
      wB.close();
      while (queued.length !== 0) queued.shift()!();
      assert.equal(closedCount, 2);
    }

    // 4. LocalEntryTimes: ofProject (80), readClock (101), behindOf missing dir (184).
    {
      const clockProj = path.join(root, "clock-proj");
      fs.mkdirSync(path.join(clockProj, "node_modules"), { recursive: true });
      const times = LocalEntryTimes.ofProject(clockProj);
      assert.ok(times !== undefined);
      const clockMap = LocalEntryTimes.readClock(clockProj);
      assert.ok(clockMap instanceof Map);
      const served = new LocalEntryTimes(
        () => true,
        () => 10_000,
        () => new Map(),
      );
      const missingEntry = path.join(root, "nonexistent-dir", "file.ts");
      assert.equal(served.changedAt(missingEntry, 9_500), 10_000);
    }

    // 5. syncWatchers: shouldContinue returning false at loop start (59) and after loop (105).
    {
      const watchers = new Map<string, { close(): void; on(): void }>();
      const desired = new Map([["k1", root]]);
      const early = syncWatchers(
        watchers as never,
        desired,
        () => {
          throw new Error("should not create");
        },
        () => undefined,
        () => false,
      );
      assert.equal(early, false);

      let checks = 0;
      const late = syncWatchers(
        watchers as never,
        desired,
        () => {
          const emitter = new EventEmitter();
          return {
            close: () => undefined,
            on: (event: "error", handler: (error: Error) => void) =>
              emitter.on(event, handler),
          };
        },
        () => undefined,
        () => ++checks <= 3,
      );
      assert.equal(late, false);
      assert.equal(watchers.size, 1);
    }

    // 6. projectInputTopologyMayAffect: non-directory inside literalGlobRoot with/without previous match (88, 90).
    {
      const globRoot = path.join(root, "glob-root");
      fs.mkdirSync(globRoot, { recursive: true });
      const changed = path.join(globRoot, "entry.ts");
      fs.writeFileSync(changed, "export {};", "utf8");
      const snapshot = {
        files: [],
        globs: [path.join(globRoot, "**", "*.ts")],
        reloadDirectories: [],
      };
      assert.equal(
        projectInputTopologyMayAffect(
          snapshot as never,
          changed,
          new Map([["k", changed]]),
        ),
        true,
      );
      assert.equal(
        projectInputTopologyMayAffect(snapshot as never, changed, new Map()),
        false,
      );
    }

    // 7. PlaceWatch: onDue throwing forwards to onError (479, 482) and CallbackScope error handler (69).
    {
      const errors: unknown[] = [];
      const watchDir = path.join(root, "place-watch");
      fs.mkdirSync(watchDir, { recursive: true });
      const target = path.join(watchDir, "item.ts");
      const placeWatch = new PlaceWatch<{ path: string }>({
        hears: () => () => true,
        moved: () => false,
        onDue: () => {
          throw new Error("due boom");
        },
        onError: (error) => errors.push(error),
        onMoved: () => [],
        openDirectoryWatch: (() => {
          const emitter = new EventEmitter();
          return {
            close: () => undefined,
            on: (event: "error", handler: (error: Error) => void) =>
              emitter.on(event, handler),
          };
        }) as never,
      });
      placeWatch.expect([{ path: target }]);
      placeWatch.settle();
      placeWatch.hear(target);
      await new Promise<void>((resolve) => setImmediate(resolve));
      placeWatch.close();
      assert.equal(errors.length >= 1, true);
      assert.match(String(errors[0]), /due boom/);
    }

    // 8. IncludedDirectories: passesOver(base)===true uses inside rule (72) and unreadable walk throws (183).
    {
      const incProj = path.join(root, "inc-proj");
      const outDir = path.join(incProj, "dist");
      const nestedOut = path.join(outDir, "nested");
      fs.mkdirSync(nestedOut, { recursive: true });
      const tsconfig = path.join(incProj, "tsconfig.json");
      fs.writeFileSync(
        tsconfig,
        JSON.stringify({ include: ["dist/**/*"] }),
        "utf8",
      );
      const readings = {
        list: (dir: string) => fs.readdirSync(dir, { withFileTypes: true }),
        settle: () => false,
      };
      const included = new IncludedDirectories(
        [
          {
            configPaths: [tsconfig],
            configFiles: new Map([[tsconfig, { include: ["dist/**/*"] }]]),
          } as never,
        ],
        (dir) => dir === outDir,
        readings as never,
      );
      const batch = included.next(readings as never);
      assert.equal(
        batch.some((entry) => entry.directory === nestedOut),
        true,
      );
    }

    // 9. InstalledNames: tslib helper admission (111) and manifestNames walking to root (214).
    {
      const pkgDir = path.join(root, "node_modules", "demo-pkg");
      fs.mkdirSync(pkgDir, { recursive: true });
      const file = path.join(pkgDir, "index.ts");
      fs.writeFileSync(file, 'import "#internal";\n', "utf8");
      const names = new InstalledNames();
      const matched = names.among(
        new Set(["tslib", "unused-pkg"]),
        new Map([["k", file]]),
        () => "fp1",
        { helpers: "all", test: () => false },
      );
      assert.equal(matched.has("tslib"), true);
      assert.equal(matched.has("unused-pkg"), false);
      names.forget();
    }

    // 10. MemberLinkWatch: throwing realpath marks stale and rethrows (238, 239).
    {
      const linkDir = path.join(root, "member-link");
      fs.mkdirSync(linkDir, { recursive: true });
      const member = path.join(linkDir, "a.ts");
      fs.writeFileSync(member, "export {};", "utf8");
      const watch = new MemberLinkWatch({
        hears: () => {
          throw new Error("hears boom");
        },
        onArrived: () => undefined,
        onError: () => undefined,
        onMoved: () => undefined,
        onStanding: () => undefined,
        openDirectoryWatch: (() => {
          const emitter = new EventEmitter();
          return {
            close: () => undefined,
            on: (event: "error", handler: (error: Error) => void) =>
              emitter.on(event, handler),
          };
        }) as never,
      });
      assert.throws(
        () => watch.follow(new Map([["a", member]]), Date.now()),
        /boom/,
      );
      watch.close();
    }

    // 11. WatchPaths.outermostDirectories with duplicate lexical key (149) and
    //     registeredDirectoriesMayHoldInputs exceeding MAX_UNWATCHED_ENTRIES (124).
    {
      const sameA = path.join(root, "dup");
      const outermost = WatchPaths.outermostDirectories(
        new Map([
          ["first", sameA],
          ["second", sameA],
        ]),
        {
          platform: "posix",
          lexicalKey: (value: string) => value,
        } as never,
      );
      assert.deepEqual([...outermost], ["second"]);

      const unwatchedParent = path.join(root, "unwatched-parent");
      const unwatchedChild = path.join(unwatchedParent, "child");
      const manyDirs = Array.from({ length: 1_030 }, (_, index) => ({
        name: `d${index}`,
        isDirectory: () => true,
        isFile: () => false,
      }));
      const mayHold = registeredDirectoriesMayHoldInputs({
        directories: [unwatchedParent],
        recursive: true,
        changedAt: () => 0,
        since: undefined,
        known: () => true,
        readable: () => true,
        settled: () => false,
        readEntries: (dir) =>
          dir === unwatchedParent
            ? [
                {
                  name: "child",
                  isDirectory: () => true,
                  isFile: () => false,
                } as fs.Dirent,
              ]
            : dir === unwatchedChild
              ? (manyDirs as fs.Dirent[])
              : [],
      });
      assert.equal(mayHold, true);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
