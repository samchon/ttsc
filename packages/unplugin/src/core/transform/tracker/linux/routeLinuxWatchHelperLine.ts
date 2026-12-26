import type { LinuxWatchHelper } from "./LinuxWatchHelper";
import { referenceLinuxWatchHelper } from "./referenceLinuxWatchHelper";

/**
 * Apply one line of the Linux watch helper's output to the subscription or sync
 * it names (samchon/ttsc#1426).
 *
 * The helper writes events and replies in the order it produced them, so a
 * sync's answer arrives after every event read before it. The decision is a
 * table over what the line carries:
 *
 * - Invalid JSON or a non-object value is ignored. Parsed objects mark output
 *   receipt for startup policy; an unknown id invokes no owner callback.
 * - `overflow` refuses pending syncs and tells every subscription about the
 *   loss. A later sync cannot recover a dropped event (#3351).
 * - `synced` releases the sync waiting on that id.
 * - `ready` makes a subscription live, and `error` refuses it.
 * - `gone` ends a subscription whose directory went away.
 * - Another line with a live subscription id and string name is one named event.
 *   Only an explicit `change` type is content; other types are `rename`.
 *
 * @evidence contracts/common.md#principled-implementation
 *   A lost event has no known watch id. Pending drains and subscriptions
 *   receive the loss before another line can acknowledge them.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One transport decoder selects lifecycle or event callbacks; subscription
 *   owners interpret scope without learning the JSON record representation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Malformed and retired ids cannot revive watchers; overflow is delivered
 *   conservatively rather than suppressed to preserve cache hits.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs and protocol list explain ordering and message precedence,
 *   following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   OS-neutral owners receive callback semantics while Linux-specific JSON
 *   framing and overflow translation remain in this native transport boundary.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Sync and subscription owners release their own references on loss. The router holds the affected sets only for this delivery.
 * @evidence contracts/performance.md#efficient-algorithms Parsing follows line length. Ordinary routing uses one id lookup. Overflow snapshots S subscriptions and D syncs in O(S + D) time and references, plus their callbacks.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A line is an event delivered once; there is no computation to share.
 */
export function routeLinuxWatchHelperLine(
  helper: LinuxWatchHelper,
  line: string,
): void {
  let record: {
    error?: unknown;
    gone?: unknown;
    id?: unknown;
    name?: unknown;
    overflow?: unknown;
    ready?: unknown;
    synced?: unknown;
    type?: unknown;
  };
  try {
    record = JSON.parse(line) as typeof record;
  } catch {
    return;
  }
  if (record === null || typeof record !== "object") return;
  helper.answered = true;
  if (record.overflow === true) {
    const subscriptions = [...helper.subscriptions.values()];
    for (const release of [...helper.syncs.values()]) release(false);
    for (const subscription of subscriptions) {
      subscription.event("rename", null);
    }
    return;
  }
  if (typeof record.id !== "number") return;
  if (record.synced === true) {
    helper.syncs.get(record.id)?.(true);
    return;
  }
  const subscription = helper.subscriptions.get(record.id);
  if (subscription === undefined) return;
  if (record.ready === true || typeof record.error === "string") {
    referenceLinuxWatchHelper(helper, -1);
    if (record.ready === true) {
      subscription.ready(true);
      return;
    }
    helper.subscriptions.delete(record.id);
    subscription.ready(false);
    return;
  }
  if (record.gone === true) {
    helper.subscriptions.delete(record.id);
    subscription.end();
    return;
  }
  if (typeof record.name === "string") {
    subscription.event(
      record.type === "change" ? "change" : "rename",
      record.name,
    );
  }
}
