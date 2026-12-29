import { SharedE2ETrace } from "ttsc/internal/e2e-trace";

/**
 * Begins a private observation identity for an actual owned native call.
 *
 * Delegates writer state, JSONL formatting, byte budgets, and integrity-failure
 * markers to {@link SharedE2ETrace.open} so every TS package uses one owner and
 * switching `root` writes into the requested scratch directory instead of
 * pinning the first root.
 *
 * @evidence contracts/common.md#principled-implementation Delegates trace correlation, root switching, byte budgeting and integrity markers to the single SharedE2ETrace owner while preserving explicit pid (0/null) forwarding.
 * @evidence contracts/common.md#clear-and-simple-design Thin adapter translating lint's `{ record(event, data) }` shape onto `SharedE2ETrace.open`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Keeps no process-global root singleton of its own and never alters product responses.
 * @evidence contracts/common.md#meaningful-documentation States delegation to SharedE2ETrace and root-switching behavior.
 */
export function beginLintTrace(
  root: string | undefined = process.env.TTSC_E2E_TRACE,
  budget: number = 256 * 1024 * 1024,
):
  | {
      record: (event: string, data: Record<string, unknown>) => void;
    }
  | undefined {
  const record = SharedE2ETrace.open(root, {
    requireDirectory: true,
    limits: { event: budget, writer: budget },
  });
  if (record === undefined) return undefined;
  return {
    record: (event: string, data: Record<string, unknown>): void => {
      record(event, {
        pid: Object.hasOwn(data, "pid") ? data.pid : process.pid,
        data,
      });
    },
  };
}
