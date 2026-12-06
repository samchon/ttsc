import { createRequire } from "node:module";
import { inspect } from "node:util";

import { E2eProcessTrace } from "./E2eProcessTrace";

/**
 * Checks a cell's selected case IDs against awaited outcomes.
 *
 * Supply the required IDs from the cell's coverage plan. Run the registered
 * callbacks and verify after every independent callback has settled.
 *
 * @evidence contracts/common.md#principled-implementation The admitted ID, awaited operation and retained settlement give each planned case an independent verdict.
 * @evidence contracts/common.md#clear-and-simple-design Callers supply expected IDs and invoke real operations. The ledger owns admission and outcome verification, and a passive observer may publish them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither an expectation nor a missing or skipped callback gives evidence of a successful case.
 * @evidence contracts/common.md#meaningful-documentation The constructor accepts a run-local plan. Callers wait for each operation and verify after all independent cases settle.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The ledger owns only in-memory records. A caller may choose a native operation or observer.
 * @evidence contracts/performance.md#efficient-algorithms Case admission and publication use keyed maps. Verification walks the plan and saved failures once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work One ledger certifies one run. Sharing receipts across different runtimes or attempts cannot certify their outcomes.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The ledger holds one record per planned ID and any admission or observer failures. The case owns its resources and the trace observer owns its own effects.
 */
export class CaseReceipts {
  private readonly plan = new Map<string, CaseReceipts.Expectation>();
  private readonly results = new Map<
    string,
    CaseReceipts.Receipt | undefined
  >();
  private readonly errors: Error[] = [];

  constructor(private readonly props: CaseReceipts.IProps) {
    for (const item of props.expected) {
      if (this.plan.has(item.id))
        throw new Error(`Duplicate case in coverage plan: ${item.id}`);
      this.plan.set(item.id, item);
    }
  }

  /**
   * Awaits the selected callback and retains its outcome for verification.
   *
   * @evidence contracts/common.md#principled-implementation The first entry claims the ID before invoking the callback. Await distinguishes a fulfilled callback from any synchronous or asynchronous failure. A skip requires a non-empty reason.
   * @evidence contracts/common.md#clear-and-simple-design The callback owns its work and resources. The returned promise settles after observation. Verification owns the collective verdict.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A duplicate or unplanned case cannot run. Original rejection values remain intact, and false never becomes a passing receipt.
   * @evidence contracts/common.md#meaningful-documentation Documents awaited settlement and distinct outcomes. The receipt stores the callback's elapsed milliseconds, excluding publication.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operation runs callbacks and reads a monotonic clock. Callbacks own native boundaries.
   * @evidence contracts/performance.md#efficient-algorithms Enter and publish each use constant map operations per callback, plus the observer's own work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A case executes once per cell. Later cells run under their own inputs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each admitted ID has one result or outstanding marker. The ledger owns no child, file handle or timer.
   */
  public async run(
    id: string,
    run: () =>
      | void
      | false
      | { skip: string }
      | Promise<void | false | { skip: string }>,
  ): Promise<void> {
    if (!this.enter(id)) return;
    const started = performance.now();
    let receipt: CaseReceipts.Receipt;
    try {
      const value = await run();
      if (value === false)
        throw new Error("Callback returned false without an observed reason");
      const elapsedMs = performance.now() - started;
      receipt =
        value === undefined
          ? { id, status: "returned", elapsedMs }
          : this.skipped(id, value?.skip, elapsedMs);
    } catch (error) {
      receipt = {
        id,
        status: "failed",
        error,
        elapsedMs: performance.now() - started,
      };
    }
    this.publish(receipt);
  }

  /**
   * Records an actual decision to skip a case before invoking its callback.
   *
   * @evidence contracts/common.md#principled-implementation The skip takes one planned slot through the same admission as execution. An absent or blank reason fails. Verification compares a valid reason with the plan.
   * @evidence contracts/common.md#clear-and-simple-design The caller supplies its capability observation as a reason. The ledger uses the plan to accept or reject the decision.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No callback or successful execution is manufactured for a skipped ID.
   * @evidence contracts/common.md#meaningful-documentation Distinguishes an explicit skip before entry from an unavailable capability discovered by a callback.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller owns any native capability probe.
   * @evidence contracts/performance.md#efficient-algorithms One admission and publication per skip, plus the caller's observer.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This operation records one distinct decision per case ID.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The skip occupies one result slot and acquires no resources.
   */
  public skip(id: string, reason: string): void {
    if (this.enter(id)) this.publish(this.skipped(id, reason, 0));
  }

  /**
   * Rejects missing work, disallowed outcomes and a cell without a pass.
   *
   * @evidence contracts/common.md#principled-implementation Every planned ID must have a completed receipt. A successful cell has at least one returned case, only permitted skips and no admission or observation errors.
   * @evidence contracts/common.md#clear-and-simple-design One sweep joins outcome and plan by ID. A failure retains the original callback rejection as its cause and names the responsible case.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The plan cannot replace a missing receipt. Unknown, duplicated, running and skipped cases cannot supply positive coverage.
   * @evidence contracts/common.md#meaningful-documentation The caller verifies after the execution round. All findings are reported together and retain case identity.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Verification compares in-memory IDs and outcomes without filesystem or process effects.
   * @evidence contracts/performance.md#efficient-algorithms O(P + E) time and bound for failures over P planned cases and E errors already observed.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Verification reads the current ledger each time. A previous verdict cannot certify later inputs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The ledger holds one result per admitted ID and reported misuse or observer errors. The thrown aggregate retains the causes for its caller.
   */
  public verify(): void {
    const errors = this.errors.slice();
    let returned = 0;
    for (const [id, expectation] of this.plan) {
      const result = this.results.get(id);
      if (!result) {
        const status = this.results.has(id) ? "has not settled" : "did not run";
        errors.push(new Error(`${id}: ${status}`));
      } else if (result.status === "failed") {
        errors.push(
          new Error(`${id}: callback failed`, { cause: result.error }),
        );
      } else if (result.status === "skipped") {
        if (
          expectation.skipReason === undefined ||
          result.reason !== expectation.skipReason
        )
          errors.push(new Error(`${id}: unplanned skip: ${result.reason}`));
      } else if (expectation.skipRequired) {
        errors.push(
          new Error(`${id}: expected skip: ${expectation.skipReason}`),
        );
      } else returned++;
    }
    if (!returned) errors.push(new Error("No selected case passed"));
    if (errors.length)
      throw new AggregateError(errors, "Case coverage verification failed");
  }

  /**
   * Observes settled cases through the existing opt-in E2E JSONL sink.
   *
   * @evidence contracts/common.md#principled-implementation The trace runtime owns the absolute output root, writer sequence and integrity markers. Each callback outcome supplies its own status and elapsed milliseconds.
   * @evidence contracts/common.md#clear-and-simple-design One observer adapts outcome fields to the existing test trace. It never runs or verifies a callback.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Disabled tracing creates no output. Error formatting has no authority over the actual failure retained by verification.
   * @evidence contracts/common.md#meaningful-documentation The suite identifies a logical population within the existing trace writer. Bounded failure text includes nested aggregate errors and causes.
   * @evidence contracts/portability.md#os-neutral-implementation The trace runtime resolves from its own module URL and handles native storage without shell conversion.
   * @evidence contracts/performance.md#efficient-algorithms An enabled invocation formats one settled outcome. The trace runtime appends one bounded event.
   * @evidence contracts/performance.md#reuse-equivalent-work The observer shares the existing Node module instance and writer identity. Each actual outcome has its own event.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The observer holds a suite label and runtime reference. The bounded trace sink owns writes and closes them synchronously.
   */
  public static trace(suite: string): (receipt: CaseReceipts.Receipt) => void {
    const trace = createRequire(import.meta.url)(
      E2eProcessTrace.runtimePath,
    ) as {
      begin(): string | undefined;
      record(
        event: string,
        invocation: string,
        fields: Record<string, unknown>,
      ): void;
    };
    return (receipt) => {
      const invocation = trace.begin();
      if (!invocation) return;
      const { id, status, elapsedMs } = receipt;
      trace.record("scenario-result", invocation, {
        pid: process.pid,
        data: {
          suite,
          id,
          outcome: status,
          elapsedMs,
          writerRuntime: process.version,
          ...(status === "skipped" ? { reason: receipt.reason } : {}),
          ...(status === "failed"
            ? {
                error: inspect(receipt.error, {
                  customInspect: false,
                  depth: 5,
                  maxArrayLength: 25,
                  maxStringLength: 4096,
                }),
              }
            : {}),
        },
      });
    };
  }

  private enter(id: string): boolean {
    if (!this.plan.has(id))
      this.errors.push(new Error(`Unexpected case: ${id}`));
    else if (this.results.has(id))
      this.errors.push(new Error(`Duplicate execution: ${id}`));
    else {
      this.results.set(id, undefined);
      return true;
    }
    return false;
  }

  private skipped(
    id: string,
    reason: unknown,
    elapsedMs: number,
  ): CaseReceipts.Receipt {
    return typeof reason === "string" && reason.trim().length !== 0
      ? { id, status: "skipped", reason, elapsedMs }
      : {
          id,
          status: "failed",
          error: new Error("Skipping requires a non-empty reason"),
          elapsedMs,
        };
  }

  private publish(receipt: CaseReceipts.Receipt): void {
    this.results.set(receipt.id, receipt);
    try {
      this.props.observe?.(receipt);
    } catch (cause) {
      this.errors.push(
        new Error(`${receipt.id}: observation failed`, { cause }),
      );
    }
  }
}

export namespace CaseReceipts {
  /**
   * Expected case identity and its optional reason for non-coverage.
   *
   * @evidence contracts/common.md#principled-implementation A case either must run, may skip for its stated reason, or must skip for that reason.
   * @evidence contracts/common.md#clear-and-simple-design A required skip cannot omit its reason. The plan stays independent from recorded outcomes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Expected IDs and reasons do not supply execution receipts.
   * @evidence contracts/common.md#meaningful-documentation The union describes native capability policies without inferring them from a platform name.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type stores case IDs and reasons without OS effects.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This is data, with no traversal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type contains no cache.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Receipt storage belongs to the run's ledger.
   */
  export type Expectation = { id: string } & (
    | { skipReason?: undefined; skipRequired?: false }
    | { skipReason: string; skipRequired?: boolean }
  );

  /**
   * A completed invocation or skip and its callback time in milliseconds.
   *
   * @evidence contracts/common.md#principled-implementation The discriminant associates only a skipped case with a reason and only a failed case with its original rejection.
   * @evidence contracts/common.md#clear-and-simple-design Timing and identity apply to every outcome. Verification and artifact consumers can interpret cases independently.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The type keeps failure and non-coverage distinct from a returned callback.
   * @evidence contracts/common.md#meaningful-documentation Identifies timing units and the significance of the carried fields.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation In-memory outcomes do not require native facilities.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This type does not compute an observation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A receipt belongs to one actual callback or skip decision.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result contains no resources to release.
   */
  export type Receipt = { id: string; elapsedMs: number } & (
    | { status: "returned" }
    | { status: "failed"; error: unknown }
    | { status: "skipped"; reason: string }
  );

  /**
   * A cell's coverage plan and optional observer of actual settlements.
   *
   * @evidence contracts/common.md#principled-implementation The required plan and optional output sink have distinct uses. An observer's result cannot satisfy an expected case.
   * @evidence contracts/common.md#clear-and-simple-design The plan is supplied once and observation is a single passive callback.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No expected outcome or timing is silently submitted through this constructor contract.
   * @evidence contracts/common.md#meaningful-documentation Names both inputs and specifies their responsibilities.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Neither field prescribes a platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This interface defines no computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller supplies the actual cell plan.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller-owned observers acquire any native resources they need.
   */
  export interface IProps {
    expected: readonly Expectation[];

    /**
     * Receive each settled outcome after the ledger stores it.
     *
     * @evidence contracts/common.md#principled-implementation The observer receives the outcome stored for that invocation. A thrown error is recorded separately and fails verification.
     * @evidence contracts/common.md#clear-and-simple-design One optional callback receives the same discriminated receipt for success, skip or failure.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The callback has no return value that could substitute for a case outcome.
     * @evidence contracts/common.md#meaningful-documentation The callback is synchronous and runs only after a result has been stored.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The callback signature specifies no native operation. Its implementation owns any platform effects.
     * @evidenceExclude contracts/performance.md#efficient-algorithms This signature defines no traversal. Publication calls the callback once per result.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each receipt belongs to the operation that produced it.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The callback owns any resource acquired to observe the settled result.
     */
    observe?: (receipt: Receipt) => void;
  }
}
