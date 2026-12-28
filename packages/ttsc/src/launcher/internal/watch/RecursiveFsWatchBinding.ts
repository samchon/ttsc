import fs from "node:fs";
import path from "node:path";

import { attemptEach } from "../../../system/process/attemptEach";
import type { FilesystemWatch } from "./FilesystemWatch";
import { abortWatch } from "./abortWatch";

/**
 * Serve `FseventsStreams` through Node's recursive `fs.watch`, for a macOS
 * installation without the `fsevents` package (samchon/ttsc#2962).
 *
 * On macOS, libuv serves every directory watch of a thread from one
 * FSEventStream. It builds that stream anew whenever a watch opens or closes,
 * and what happens in between reaches nobody. One watch for each directory
 * therefore lost events of all others whenever a directory appeared. Here the
 * registry opens one watch for each outermost directory, so the directories
 * below join it without moving the stream. Whenever the stream did move, every
 * open tree is told that it may have lost events, once the new stream runs.
 *
 * Events the system itself dropped stay unnoticed, because libuv discards that
 * notice. The topology keeps a second source for them (`secondSourceMembers`).
 *
 * `fs.watch` does not tell what kind of entry an event names. Each `rename` is
 * passed on as the move of a directory, so the registry tells it to the watches
 * at and below the path as well.
 *
 * @evidence contracts/common.md#principled-implementation Losses follow from the rebuilt stream, so the binding avoids the rebuild where it can and announces it where it cannot.
 * @evidence contracts/common.md#clear-and-simple-design The registry keeps streams, subscriptions and delivery; this binding only maps one native watch to its flags.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Node's documented watch is called as it is, and an interval nothing observed is reported instead of assumed quiet.
 * @evidence contracts/common.md#meaningful-documentation The prose states the cause of the loss, what is announced and what stays unnoticed.
 * @evidence contracts/portability.md#os-neutral-implementation Only the macOS dispatcher constructs it, where Node serves recursion natively.
 * @evidence contracts/performance.md#efficient-algorithms Constant work per event, and one visit per open tree after the watches moved.
 * @evidence contracts/performance.md#reuse-equivalent-work Watches that open or close together share one notice.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A stopped watch leaves the set at once, and the last one cancels the notice.
 */
export class RecursiveFsWatchBinding {
  private notice: NodeJS.Timeout | undefined;
  /** What tells each open tree that it may have lost events. */
  private readonly notices = new Set<() => void>();

  /**
   * @param native Opens one recursive watch; `fs.watch` by default.
   * @param exists Whether an entry stands; asked only for one that carries the
   *   name of its tree.
   */
  public constructor(
    private readonly native: FilesystemWatch = fs.watch,
    private readonly exists: (location: string) => boolean = fs.existsSync,
  ) {}

  /**
   * Watch a directory tree.
   *
   * @param root The directory, spelled as the filesystem names it.
   * @param handler Receives the absolute path and the flags of each event.
   * @param onFailure Receives the error that ended the watch.
   * @returns Stops the watch.
   * @evidence contracts/common.md#principled-implementation An event of the root itself carries only its name, which is passed on as the root and also as an entry where one of that name stands.
   * @evidence contracts/common.md#clear-and-simple-design One native call with its events mapped in place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An event without a name is a possible loss, never dropped.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what each callback receives.
   * @evidence contracts/portability.md#os-neutral-implementation Names are joined with the native separator below the caller's physical root.
   * @evidence contracts/performance.md#efficient-algorithms One join per event, and one lookup for one that carries the root's name.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The registry shares one tree among its watches.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Setup owns the handle until subscription succeeds. Release detaches callbacks before closing and schedules surviving trees even on failure.
   */
  public watch(
    root: string,
    handler: (file: string, flags: number) => void,
    onFailure: (error: Error) => void,
  ): () => void {
    const own = path.basename(root);
    let closed = false;
    let opening = true;
    const watcher = this.native(
      root,
      { persistent: true, recursive: true },
      (event, name) => {
        if (closed) return;
        if (name === null) return handler(root, MUST_SCAN);
        const flags = event === "change" ? MODIFIED : RENAMED | DIRECTORY;
        const target = path.join(root, name);
        if (name === own) {
          handler(root, flags);
          if (closed || !this.exists(target)) return;
        }
        handler(target, flags);
      },
    );
    const notice = (): void => handler(root, MUST_SCAN);
    const stop = (): void => {
      if (closed) return;
      closed = true;
      this.notices.delete(notice);
      try {
        watcher.close();
      } finally {
        this.announceLater();
      }
    };
    try {
      watcher.on("error", (error) => {
        if (closed) return;
        // No stream owns the registration until watch returns (#3201).
        if (opening) throw error;
        onFailure(error);
      });
      this.notices.add(notice);
      this.announceLater();
      opening = false;
      return stop;
    } catch (error) {
      abortWatch(error, stop);
    }
  }

  /** Tell every open tree about the rebuilt stream once that stream runs. */
  private announceLater(): void {
    clearTimeout(this.notice);
    this.notice = undefined;
    if (this.notices.size === 0) return;
    this.notice = setTimeout(() => {
      this.notice = undefined;
      attemptEach([...this.notices], (notice) => {
        if (this.notices.has(notice)) notice();
      });
    }, REBUILD_MS);
    this.notice.unref();
  }
}

/**
 * How long after a watch opened or closed the rebuilt stream surely runs. libuv
 * starts it on a thread of its own, within a few milliseconds, and tells nobody
 * when. A later notice only delays what was lost.
 */
const REBUILD_MS = 200;

// The flags of CoreServices (`kFSEventStreamEventFlag*`).
const MUST_SCAN = 0x1;
const RENAMED = 0x800;
const MODIFIED = 0x1000;
const DIRECTORY = 0x20000;
