import { attemptEach } from "../../../system/process/attemptEach";
import { WatchSetupFailure } from "./WatchSetupFailure";
import { abortWatch } from "./abortWatch";
import { isWatchLimit } from "./isWatchLimit";

/**
 * Reconcile the live watchers with the desired set.
 *
 * Missing watchers are created first and the ones no longer desired are closed
 * afterwards, so a change of coverage leaves no gap. A creation that fails
 * keeps an obsolete watcher only while that one hears the place left without
 * its own, which `covers` tells. Every other obsolete watcher is closed
 * whatever failed, or one directory that never opens would keep them all for
 * the session. This ordering alone does not prove native coverage during
 * backend failure. Only the current registration can report through `onError`.
 * An old handle can still report an error during close or after another handle
 * has taken its place (#3130). A failure delivered during subscription belongs
 * to setup. If setup stops the owner, its shutdown has already drained the live
 * map, so the opener must release the unpublished handle (#3202).
 *
 * Where the system grants no more watches, every obsolete watcher is closed at
 * once and the refused creation is tried again: they hold what it needs. A
 * second refusal ends the pass, since every later creation would fail the same
 * way and report it again (samchon/ttsc#2268). The report names the limit to
 * raise. Only this report supplies a query for all desired keys still missing.
 * Use it during the callback to account for skipped registrations (#3325). If
 * cleanup fails too, report both failures without retrying (#3356).
 *
 * The opener can accept synchronous notifications through `current`. Once setup
 * ends, only its published handle can deliver them. A later error carries
 * `ended` and the retired handle, even during another open (#3397). The owner
 * can then look up that registration's observations by handle (#3528).
 *
 * @param covers Whether the watcher under the first key also hears the place of
 *   the second; none does by default.
 * @param platform The system whose limit an exhausted creation names.
 * @returns `false` when a creation failed or `shouldContinue` stopped the pass.
 * @evidence contracts/common.md#principled-implementation An obsolete watcher is worth keeping only for the coverage a failed creation did not replace, and never at the price of a desired one. An exhausted limit is a property of the system and not of one path, so it ends the pass once nothing obsolete is left to give back.
 * @evidence contracts/common.md#clear-and-simple-design One registration owns its setup state. Its event and error callbacks check the same handle against the live map, independently of later opens and closes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A successful release permits one retry. Failed cleanup keeps its cause and the native limit in the report.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain the order, what a failure retains, late failure, an exhausted limit and interruption following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native watcher construction is injected through one supported boundary while the shared reconciler preserves its error and close semantics.
 * @evidence contracts/performance.md#efficient-algorithms One desired-map pass and one live-map pass inspect D desired and L live entries, and at most one more live-map pass follows an exhausted limit. Each obsolete watcher is compared with the failed keys, of which there are normally none. Indexed key text, shouldContinue, create, error subscription and close callbacks contribute their own costs, including delegated native observation/lifecycle work. D/L and key text are uncapped here.
 * @evidence contracts/performance.md#reuse-equivalent-work A still-live watcher under the same desired key is reused. The limit report queries the desired and live maps directly without copying or scanning their remaining keys.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A subscription holds its own key, location, handle, error reporter and the live registry. The setup predicate expires after subscription. The desired map, creator and failed keys stay with the pass. Shutdown attempts every live close and can propagate backend failures.
 */
export function syncWatchers<T extends SynchronizedWatcher>(
  watchers: Map<string, T>,
  desired: ReadonlyMap<string, string>,
  create: (location: string, key: string, current: () => boolean) => T,
  onError: (
    location: string,
    error: unknown,
    missing?: (key: string) => boolean,
    ended?: true,
    watcher?: T,
  ) => void,
  shouldContinue: () => boolean = () => true,
  covers: (watcher: string, place: string) => boolean = () => false,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const failed: string[] = [];
  const open = (key: string, location: string): boolean =>
    openWatcher(watchers, key, location, create, onError, shouldContinue);
  const retire = (kept: (key: string) => boolean): boolean => {
    let closed = false;
    attemptEach(watchers, ([key, watcher]) => {
      if (desired.has(key) || kept(key)) return;
      watchers.delete(key);
      watcher.close();
      closed = true;
    });
    return closed;
  };
  for (const [key, location] of desired) {
    if (!shouldContinue()) return false;
    if (watchers.has(key)) continue;
    try {
      try {
        if (!open(key, location)) return false;
      } catch (error) {
        if (!isWatchLimit(error) || !shouldContinue()) throw error;
        let released: boolean;
        try {
          released = retire(() => false);
        } catch (failure) {
          throw new WatchSetupFailure(error, failure);
        }
        if (!released || error instanceof WatchSetupFailure) throw error;
        if (!shouldContinue() || !open(key, location)) return false;
      }
    } catch (error) {
      failed.push(key);
      if (isWatchLimit(error)) {
        onError(
          location,
          watchLimitError(error, platform),
          (candidate) => desired.has(candidate) && !watchers.has(candidate),
        );
        break;
      }
      onError(location, error);
    }
  }
  if (!shouldContinue()) return false;
  retire((key) => failed.some((place) => covers(key, place)));
  return failed.length === 0 && shouldContinue();
}

/**
 * Create both listeners outside the reconciliation frame. A surviving
 * registration must not keep the desired map or the opener's work (#3528).
 */
function openWatcher<T extends SynchronizedWatcher>(
  watchers: Map<string, T>,
  key: string,
  location: string,
  create: Parameters<typeof syncWatchers<T>>[2],
  onError: Parameters<typeof syncWatchers<T>>[3],
  shouldContinue: () => boolean,
): boolean {
  let watcher: T | undefined;
  let subscribing: (() => boolean) | undefined = shouldContinue;
  const current = (): boolean =>
    subscribing !== undefined
      ? subscribing()
      : watcher !== undefined && watchers.get(key) === watcher;
  let failure: Error | undefined;
  try {
    const handle = create(location, key, current);
    watcher = handle;
    if (shouldContinue()) {
      handle.on("error", (error) => {
        if (subscribing) {
          failure ??= error;
          return;
        }
        if (!current()) return;
        watchers.delete(key);
        attemptEach(
          [onError],
          (report) => report(location, error, undefined, true, handle),
          () => handle.close(),
        );
      });
      subscribing = undefined;
      if (failure !== undefined) throw failure;
      if (shouldContinue()) {
        watchers.set(key, handle);
        return true;
      }
    }
  } catch (error) {
    subscribing = undefined;
    if (watcher === undefined) throw error;
    const handle = watcher;
    abortWatch(error, () => handle.close());
  }
  subscribing = undefined;
  watcher.close();
  return false;
}

type SynchronizedWatcher = {
  close(): void;
  on(event: "error", listener: (error: Error) => void): unknown;
};

/** The refusal with what to do about it, under the code it was raised with. */
function watchLimitError(cause: unknown, platform: NodeJS.Platform): Error {
  return Object.assign(
    new Error(
      `${cause instanceof Error ? cause.message : String(cause)}. ` +
        "Changes in the directories left unwatched start no build. " +
        (platform === "linux"
          ? "Raise fs.inotify.max_user_watches or fs.inotify.max_user_instances with sysctl, or watch a smaller project."
          : "Raise the limit of open files, or watch a smaller project."),
      { cause },
    ),
    { code: (cause as NodeJS.ErrnoException).code },
  );
}
