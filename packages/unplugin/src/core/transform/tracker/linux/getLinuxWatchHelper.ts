import readline from "node:readline";
import { resolveBinary } from "ttsc/binary";

import { traceProcessSpawn } from "../../../tracing/traceProcessSpawn";
import { stopWatchHelper } from "../stopWatchHelper";
import { LINUX_WATCH_HELPER } from "./LINUX_WATCH_HELPER";
import type { LinuxWatchHelper } from "./LinuxWatchHelper";
import { routeLinuxWatchHelperLine } from "./routeLinuxWatchHelperLine";

/**
 * Return the process-wide Linux watch helper, starting it on first use, or
 * `undefined` when there is none to start (samchon/ttsc#1426).
 *
 * The helper is the `__watch` command of ttsc's platform binary, found by
 * ttsc's own rules (`ttsc/binary`), so it always comes from the binary ttsc
 * itself uses. It owns one inotify instance and forwards the kernel's queue
 * overflow notice, which libuv discards. Readiness and ordered sync qualify the
 * native notification scope; helper construction alone proves no input. When
 * the helper exits, every subscription ends and every sync is released
 * unanswered, so each watch's observer stops vouching for anything; the next
 * watch starts a new helper. A binary that exits before the decoder receives
 * parsed object output is not tried again. A start that the system refused for
 * lack of a resource says nothing of the binary, so the next watch tries again.
 * Output receipt is separate from a successful subscription or sync
 * acknowledgment.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The compiler-owned binary resolves the native protocol producer; exit
 *   invalidates all subscriptions and unanswered syncs before a later helper starts.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One process-wide holder owns startup and failure routing, while subscription
 *   opening and request reference accounting stay in their dedicated operations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   A binary that never answers is refused instead of repeatedly restarting an
 *   unsupported command or silently replacing loss-aware native notifications.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain protocol provenance, failure propagation and retry
 *   conditions under the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   OS-neutral startup uses ttsc/binary and argument-array spawn with windowsHide;
 *   native availability is observed rather than inferred from filesystem naming.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Reusing the current helper is one holder lookup. Cold acquisition pays the
 *   binary resolver's native/module lookup, path-key checks and process startup.
 *   Failure snapshots live subscriptions and syncs once, O(S + D) references
 *   plus their delegated callbacks. Decoding later stdout lines follows their
 *   text and routed subscriber populations rather than project file count.
 *   Enabled private tracing additionally serializes actual argv/lifecycle
 *   observations and appends their bytes under its writer budget.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   All directory subscriptions share one live helper. Failure clears only that
 *   instance; refused binary paths prevent repeating equivalent unsupported starts.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   One current child serves process-owned subscriptions and is unreferenced
 *   between requests; exit clears live state. Refused binary strings persist
 *   for process lifetime and grow with distinct rejected resolved binary paths.
 *   Stdio and line assembly belong to that process lifetime; a partial output
 *   line retains its received text until framing completes or the stream ends.
 */
export function getLinuxWatchHelper(
  /** How the host finds and starts the binary; its own ways when omitted. */
  host: {
    resolveBinary: () => string | null;
    spawn: typeof traceProcessSpawn;
  } = { resolveBinary, spawn: traceProcessSpawn },
): LinuxWatchHelper | undefined {
  if (LINUX_WATCH_HELPER.current !== undefined) {
    return LINUX_WATCH_HELPER.current;
  }
  const binary = host.resolveBinary();
  if (binary === null || LINUX_WATCH_HELPER.refused.has(binary)) {
    return undefined;
  }
  // Node throws some errors of a start and reports the others at the child.
  const refuse = (cause: unknown): void => {
    const code = (cause as NodeJS.ErrnoException | null | undefined)?.code;
    if (code === undefined || !SHORTAGES.has(code))
      LINUX_WATCH_HELPER.refused.add(binary);
  };
  let child;
  try {
    child = host.spawn(binary, ["__watch"], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch (error) {
    refuse(error);
    return undefined;
  }
  const helper: LinuxWatchHelper = {
    answered: false,
    child,
    nextId: 1,
    pending: 0,
    subscriptions: new Map(),
    syncs: new Map(),
  };
  const fail = (cause?: unknown): void => {
    if (LINUX_WATCH_HELPER.current === helper) {
      LINUX_WATCH_HELPER.current = undefined;
    }
    if (!helper.answered) refuse(cause);
    const subscriptions = [...helper.subscriptions.values()];
    helper.subscriptions.clear();
    for (const release of [...helper.syncs.values()]) release(false);
    for (const subscription of subscriptions) subscription.end();
    helper.pending = 0;
  };
  child.on("error", fail);
  child.on("exit", fail);
  // Writing to a helper that already exited fails its pipe; the exit reports it.
  child.stdin?.on("error", () => undefined);
  // Without a file descriptor left, the system starts nothing and Node leaves
  // the streams undefined, against its types. The error follows in a later turn.
  if (child.stdout) {
    readline
      .createInterface({ input: child.stdout, crlfDelay: Infinity })
      // Readline repeats an error of its input. A helper nobody can hear is
      // lost, so its watches end and it is stopped.
      .on("error", () => {
        fail();
        stopWatchHelper(child);
      })
      .on("line", (line) => routeLinuxWatchHelperLine(helper, line));
  }
  child.unref();
  (child.stdout as { unref?: () => void } | null)?.unref?.();
  LINUX_WATCH_HELPER.current = helper;
  return helper;
}

/** What `spawn` reports when the system lacks a descriptor or a process slot. */
const SHORTAGES: ReadonlySet<string> = new Set([
  "EAGAIN",
  "EMFILE",
  "ENFILE",
  "ENOMEM",
]);
