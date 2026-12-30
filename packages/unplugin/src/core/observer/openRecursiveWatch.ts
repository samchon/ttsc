import { CallbackScope } from "ttsc/internal/callback-scope";

import { openLinuxDirectoryObserver } from "../transform/tracker/linux/openLinuxDirectoryObserver";

/**
 * Open the recursive observer for one input observer scope on a platform whose
 * scopes are not brokered: Windows and macOS open theirs in the isolated watch
 * broker instead (`openIsolatedRecursiveWatch`, chosen by
 * `selectRecursiveWatch`).
 *
 * It never keeps a host process alive by itself. Errors are reported to
 * `onError`, which moves the scope's entries to the bounded fallback poll
 * instead of losing them.
 *
 * The Linux directory observer watches admitted directories and those its
 * handle's `track` names (samchon/ttsc#1389), where Node's recursive traversal
 * would open one watch per file. Enumeration still sees entries it does not
 * admit. Its watches live in the Linux helper and go live asynchronously
 * (samchon/ttsc#1426), so once they are, the scope re-checks entries through
 * one unattributed callback: an entry could have changed before any watch heard
 * it. That callback requests a recheck, not proof of a complete event history.
 * If it throws, the scope is closed and `onError` is told. Unsupported helper
 * platforms or acquisition errors must fall back through the owning observer's
 * failure handling.
 *
 * @evidence contracts/common.md#principled-implementation Directory-level observation watches admitted paths and triggers a readiness recheck; a failure reaches the owner's conservative fallback.
 * @evidence contracts/common.md#clear-and-simple-design The Linux observer owns coverage, readiness and failure; this function adds only the recheck that an input observer needs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Readiness triggers actual recorded-state checks, without assuming handle construction proves earlier unchanged inputs.
 * @evidence contracts/common.md#meaningful-documentation The prose explains recursive emulation cost and why asynchronous startup requires an unattributed event.
 * @evidence contracts/portability.md#os-neutral-implementation It delegates to the Linux helper, whose availability must actually hold. Errors withdraw authority through the owner rather than pretending unsupported helper platforms work.
 * @evidence contracts/performance.md#efficient-algorithms The helper enumerates admitted directory topology: D directory acquisitions still inspect E listed entries, native metadata and admission callbacks.
 * @evidence contracts/performance.md#reuse-equivalent-work The shared Linux watch helper owns backend subscriptions, while scope callbacks keep their own coverage and proof conditions.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned handle owns a scope until close. Helper directory count follows admitted and explicitly tracked topology. The observer closes failed, unused external and disposed scopes; this wrapper adds no rollback or timeout beyond its backend.
 */
export function openRecursiveWatch(
  root: string,
  listener: (eventType: string, file: string | null) => void,
  onError: () => void,
  admit: (directory: string) => boolean = () => true,
): {
  close(): void;
  track?(file: string, subtree?: boolean): void;
  prune?(): void;
} {
  const observer = openLinuxDirectoryObserver(root, admit, listener, onError);
  // A recheck that fails has compared nothing, so the scope is lost as well.
  const callbacks = new CallbackScope(() => {
    observer.close();
    onError();
  });
  callbacks.follow(
    "the recheck of a scope whose watches went live",
    observer.ready.then((live) => {
      if (live && !callbacks.closed) listener("rename", null);
    }),
  );
  return {
    ...observer,
    close: () => {
      callbacks.close();
      observer.close();
    },
  };
}
