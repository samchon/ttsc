import type { DirectoryWatcher } from "./DirectoryWatcher";
import type { FilesystemWatch } from "./FilesystemWatch";
import { FseventsStreams } from "./FseventsStreams";
import { RecursiveFsWatchBinding } from "./RecursiveFsWatchBinding";
import { watchDirectoryThroughFsWatch } from "./watchDirectoryThroughFsWatch";
import { watchFilesystem } from "./watchFilesystem";

/**
 * Watch a directory's entries, or everything below it when `recursive`.
 *
 * On macOS, the `fsevents` binding keeps directory streams independent of
 * libuv's process-wide `fs.watch` stream. A dropped-events notice reaches each
 * affected watch with a `null` filename, so its owner re-reads its inputs. When
 * the optional binding cannot be loaded, macOS warns once and serves the same
 * streams through `fs.watch` (`RecursiveFsWatchBinding`). Other platforms use
 * `fs.watch` through `watchFilesystem`, which gives the notice on Linux.
 *
 * @param location The directory, spelled as the filesystem names it.
 * @param recursive Whether entries below subdirectories are heard.
 * @param listener Receives `change` or `rename` and a relative entry name, or
 *   `null` when anything below the directory may have changed. The final flag
 *   marks an observation gap that needs a content recheck.
 * @param backend What the platform offers; this system's by default.
 * @returns The open watch.
 * @evidence contracts/common.md#principled-implementation Backend selection preserves relative names and observation-gap notifications through one shared subscription contract.
 * @evidence contracts/common.md#clear-and-simple-design The dispatcher chooses a stream registry or the fs.watch adapter without duplicating event interpretation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The substitute registry serves an unavailable optional production binding, whose absence is warned about; no foreign watcher method is monkeypatched.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs and parameters explain backend choice, relative names, gaps and returned ownership following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation macOS's optional FSEvents binding is isolated explicitly; all other native subscriptions use Node's supported fs.watch API.
 *
 * @evidence contracts/performance.md#efficient-algorithms Cached availability selects one backend. Registration delegates path resolution, native subscription setup and, for FSEvents, ancestor lookup/descendant subscription transfers; event work remains with the selected backend. Delegated path/depth/watch populations are not bounded by this one-watch result.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work The optional binding is loaded once per thread; eligible macOS subscriptions share the registry's ancestor streams rather than constructing independent registries.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Returned subscriptions transfer close responsibility to their caller; the shared registry retains binding availability and active stream/watch indexes. Closing the last stream subscriber removes logical ownership and attempts native stop; FSEvents stop errors are swallowed, so physical release is not confirmed on failure.
 */
export function watchDirectory(
  location: string,
  recursive: boolean,
  listener: (
    event: "change" | "rename",
    filename: string | null,
    gap?: boolean,
  ) => void,
  backend: Backend = NATIVE_BACKEND,
): DirectoryWatcher {
  if (backend.platform === "darwin")
    return backend.streams().open(location, recursive, listener);
  return watchDirectoryThroughFsWatch(
    location,
    recursive,
    listener,
    backend.watch,
  );
}

/** What a directory is watched through. */
type Backend = {
  platform: NodeJS.Platform;
  /** The streams every macOS watch joins. */
  streams: () => Pick<FseventsStreams, "open">;
  watch: FilesystemWatch;
};

const NATIVE_BACKEND: Backend = {
  platform: process.platform,
  streams: () =>
    FseventsStreams.shared() ??
    (substitute ??= new FseventsStreams(new RecursiveFsWatchBinding())),
  watch: watchFilesystem,
};

/** The streams of this thread where the `fsevents` package is missing. */
let substitute: FseventsStreams | undefined;
