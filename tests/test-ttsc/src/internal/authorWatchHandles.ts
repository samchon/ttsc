import type { DirectoryWatcher } from "../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import type { FilesystemWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";

/**
 * Native watch handles that a unit names, fails and refuses to close.
 *
 * Each handle goes by the location it was opened for. No native watch opens.
 */
export function authorWatchHandles(): {
  /** The locations whose handles were closed, in the order of the attempts. */
  closed: string[];
  /** Tells the last handle of a location that its watch failed. */
  fail: (location: string, error: Error) => void;
  /** The same opener under the signature of `fs.watch`. */
  native: FilesystemWatch;
  /** Opens one handle. */
  open: (location: string) => DirectoryWatcher;
  /** What closing a handle of a location throws. */
  refusals: Map<string, Error>;
} {
  const closed: string[] = [];
  const listeners = new Map<string, (error: Error) => void>();
  const refusals = new Map<string, Error>();
  const open = (location: string): DirectoryWatcher => ({
    close: () => {
      closed.push(location);
      const refusal = refusals.get(location);
      if (refusal !== undefined) throw refusal;
    },
    on: (_event, listener) => listeners.set(location, listener),
  });
  return {
    closed,
    fail: (location, error) => listeners.get(location)!(error),
    native: open as unknown as FilesystemWatch,
    open,
    refusals,
  };
}
