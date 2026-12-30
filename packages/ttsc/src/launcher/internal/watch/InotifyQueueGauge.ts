import fs from "node:fs";

import { attemptEach } from "../../../system/process/attemptEach";
import type { DirectoryWatcher } from "./DirectoryWatcher";
import type { FilesystemWatch } from "./FilesystemWatch";
import { WatchSetupFailure } from "./WatchSetupFailure";
import { isWatchLimit } from "./isWatchLimit";

/**
 * Tells the watches of one inotify queue when that queue may have dropped
 * events (samchon/ttsc#2232).
 *
 * The kernel drops an event while the queue already holds
 * `fs.inotify.max_queued_events` of them and queues one overflow notice, which
 * libuv discards. The loss still shows. libuv reads the queue until it is empty
 * within one step of the event loop and calls back at least once per event of
 * every open watch, so a queue that was full brings that many callbacks before
 * the step ends. Fewer callbacks prove that nothing was dropped.
 *
 * An event of a watch closed before its events were read brings no callback. A
 * closed watch therefore stops being heard at once, but its handle is released
 * only after the next read, so its events still count. Half the limit already
 * raises the notice, which leaves room for the events that reach a handle
 * between that read and its release. A false notice costs the owner one
 * metadata comparison, after a burst of thousands of events.
 *
 * The kernel also reports an overflow when it cannot allocate one event. That
 * loss stays unnoticed.
 *
 * @evidence contracts/common.md#principled-implementation The kernel's queue bound and libuv's read-until-empty loop make the callback count of one step an upper bound of the queue length, so a count below the limit proves completeness.
 * @evidence contracts/common.md#clear-and-simple-design One counter per read, one set of watches to tell and one list of handles to release; no helper process and no protocol.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The limit is the kernel's own, and an uncertain read is reported as a loss instead of being assumed complete.
 * @evidence contracts/common.md#meaningful-documentation The prose derives the rule, the deferred release and the margin, and names the loss it cannot see.
 * @evidence contracts/portability.md#os-neutral-implementation Only the Linux backend uses it; the limit comes from procfs with the kernel's default behind it.
 * @evidence contracts/performance.md#efficient-algorithms One increment per event. A suspected loss visits the open watches once per read.
 * @evidence contracts/performance.md#reuse-equivalent-work Every watch of the queue shares one count and one notice.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A closed watch leaves the set at once and its handle within one turn of the event loop.
 */
export class InotifyQueueGauge {
  /** The watches to tell about a loss, each by its own notice. */
  private readonly notices = new Set<() => void>();
  private readonly threshold: number;
  private heard = 0;
  private retired: DirectoryWatcher[] = [];

  /**
   * @param open Opens one watch on the queue; native `fs.watch` by default.
   * @param limit How many events the queue holds; the kernel's setting by
   *   default.
   * @param afterRead Runs a callback once the current read of the queue ended;
   *   the event loop's check phase by default.
   */
  public constructor(
    private readonly open: FilesystemWatch = fs.watch,
    limit: number = queuedEventLimit(),
    private readonly afterRead: (callback: () => void) => void = setImmediate,
  ) {
    this.threshold = Math.max(1, Math.floor(limit / 2));
  }

  /**
   * Open one watch. Its listener hears `rename` without a name when any watch
   * of the queue may have lost an event.
   *
   * A registration the kernel refuses for lack of watches is tried once more
   * after the closed ones gave theirs back. Failed cleanup ends recovery.
   *
   * @evidence contracts/common.md#principled-implementation Every callback is counted, a closed watch's too, because the count stands for the queue and not for the listeners.
   * @evidence contracts/common.md#clear-and-simple-design The returned handle keeps the two operations a watch owner uses.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Releasing closed handles early leaves their unread events uncounted, so that path reports a possible loss instead of ignoring it.
   * @evidence contracts/common.md#meaningful-documentation The summary states the notice and the one retry.
   * @evidence contracts/portability.md#os-neutral-implementation The path and the name encoding pass through unchanged.
   * @evidence contracts/performance.md#efficient-algorithms Constant work per registration and per event besides the native call.
   * @evidence contracts/performance.md#reuse-equivalent-work The queue's one gauge serves the new watch.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the handle; closing it twice is harmless.
   */
  public readonly watch = ((
    location: fs.PathLike,
    options: { persistent: true; recursive?: boolean },
    listener: (event: string, filename: string | null) => void,
  ): DirectoryWatcher => {
    let closed = false;
    const open = (): DirectoryWatcher =>
      this.open(location, options, (event, filename) => {
        this.count();
        if (!closed) listener(event, filename);
      });
    let watcher: DirectoryWatcher;
    try {
      watcher = open();
    } catch (error) {
      if (
        this.retired.length === 0 ||
        !isWatchLimit(error) ||
        error instanceof WatchSetupFailure
      )
        throw error;
      try {
        this.release();
      } catch (failure) {
        throw new WatchSetupFailure(error, failure);
      } finally {
        this.afterRead(() => this.announce());
      }
      watcher = open();
    }
    const notice = (): void => {
      // An earlier listener in this broadcast may have retired us (#3132).
      if (!closed) listener("rename", null);
    };
    this.notices.add(notice);
    return {
      close: () => {
        if (closed) return;
        closed = true;
        this.notices.delete(notice);
        if (this.retired.push(watcher) === 1)
          this.afterRead(() => this.release());
      },
      on: (event, handler) =>
        watcher.on(event, (error) => {
          if (!closed) handler(error);
        }),
    };
  }) as FilesystemWatch;

  private count(): void {
    if (this.heard === 0) this.afterRead(() => (this.heard = 0));
    this.heard += 1;
    if (this.heard === this.threshold) this.announce();
  }

  private announce(): void {
    attemptEach([...this.notices], (notice) => notice());
  }

  private release(): void {
    const retired = this.retired;
    this.retired = [];
    attemptEach(retired, (watcher) => watcher.close());
  }
}

/** The kernel's default since inotify exists. */
const DEFAULT_LIMIT = 16_384;

function queuedEventLimit(): number {
  try {
    const limit = Number(
      fs.readFileSync("/proc/sys/fs/inotify/max_queued_events", "utf8"),
    );
    if (Number.isSafeInteger(limit)) return limit;
  } catch {
    // A sandbox can hide the setting.
  }
  return DEFAULT_LIMIT;
}
