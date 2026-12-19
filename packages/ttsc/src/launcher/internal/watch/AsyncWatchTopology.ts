import path from "node:path";
import { Worker } from "node:worker_threads";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { restoreCompilerError } from "../../../internal/restoreCompilerError";
import { workerModuleUrl } from "../../../internal/workerModuleUrl";
import type { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import type { WatchMembershipAnswer } from "./WatchMembershipAnswer";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";

/**
 * Keep one watch topology and its native subscriptions on a worker thread.
 *
 * Case-policy probes, content digests and compiler listings must retain their
 * actual observations. Replacing them with path-only case caches or size/mtime
 * digests can miss directory replacements and source edits. They instead run
 * off the launcher's loop so their cost cannot delay resident-host retirement
 * or queued build decisions (#1758). This moves the cost; it does not remove
 * it. Options and publications are cloned, while callbacks stay on the caller.
 *
 * Await a publication before the build reads its inputs. Moving that baseline
 * past the build could absorb an intervening edit (#1728). Callback messages
 * and completion replies share one FIFO channel, so whenIdle completes after
 * the notifications its barrier observed have reached the launcher (#1756). A
 * build captures the delivered membership revision before it starts. Its report
 * can replace watch membership only while that revision holds in the worker.
 *
 * @evidence contracts/common.md#principled-implementation One worker owns topology decisions on cloned options while callbacks stay in the launcher. One FIFO channel orders notifications before correlated completion replies, and the worker checks a build report against the revision it observed.
 * @evidence contracts/common.md#clear-and-simple-design The facade separates option capture, reply dispatch and worker lifetime; the synchronous core retains filesystem policy and watcher ownership.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Existing native case observations, compiler membership and content proofs remain authoritative. The explicit worker factory supplies transport without replacing globals, and the default starts the actual packaged CommonJS entry without a synchronous barrier or metadata shortcut.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains off-thread cost, baseline-before-build ordering, FIFO replies and lifetime failures; constructor prose identifies data capture, callback ownership and the optional factory.
 * @evidence contracts/portability.md#os-neutral-implementation Native joins locate the packaged CommonJS entry, and the supported module bootstrap loads it through createRequire while retaining Node-owned inherited execution options and loader hooks. Structured cloning preserves maps and bigint device references; SidecarEnvironment merges native environment names before startup.
 * @evidence contracts/performance.md#efficient-algorithms One thread serves the topology lifetime. Construction copies fixed option references before cloning, with costs for option/environment bytes and module initialization; each operation clones its publication bytes and adds one pending entry while the core retains native costs.
 * @evidence contracts/performance.md#reuse-equivalent-work The worker retains current registrations, listing premises and baselines. A build's reported list is reusable only against the membership revision the launcher captured before running it.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One referenced worker, listeners, exit promise and uncapped pending map belong to the facade; creation failure precedes ownership transfer. Replies prune entries and failure rejects all entries. Close joins worker exit after native subscription close; failed close terminates and joins the thread while retaining error. Requests have no implicit deadline.
 */
export class AsyncWatchTopology {
  private readonly worker: Worker;
  private readonly exited: Promise<void>;
  private readonly pending = new Map<
    number,
    { resolve(): void; reject(error: unknown): void }
  >();
  private sequence = 0;
  private observedMembershipRevision = 0;
  private failure: unknown;
  private failed = false;
  private terminating = false;
  private closing: Promise<void> | undefined;

  /**
   * Capture data options and start the worker; callbacks remain caller-owned.
   * The optional factory observes worker transport without replacing globals.
   */
  public constructor(
    options: WatchTopologyWorkerProtocol.Options,
    private readonly callbacks: WatchTopologyWorkerProtocol.Callbacks,
    createWorker: (options: WatchTopologyWorkerProtocol.Options) => Worker = (
      selected,
    ) =>
      new Worker(
        workerModuleUrl(
          path.join(
            __dirname,
            `watchTopologyWorker${path.extname(__filename)}`,
          ),
        ),
        {
          env: SidecarEnvironment.merge(process.env, selected.env),
          workerData: selected,
        },
      ),
  ) {
    // Callers also carry build callbacks. Select only the core's data options:
    // sending the invocation wholesale would attempt to clone those functions.
    const {
      binary,
      cacheDir,
      compilerArgsCwd,
      compilerProjectSelections,
      cwd,
      emit,
      env,
      files,
      outDir,
      passthrough,
      pinCompilerProject,
      projectRoot,
      tsconfig,
    } = options;
    this.worker = createWorker({
      binary,
      cacheDir,
      compilerArgsCwd,
      compilerProjectSelections,
      cwd,
      emit,
      env,
      files,
      outDir,
      passthrough,
      pinCompilerProject,
      projectRoot,
      tsconfig,
    });
    this.worker.on("message", (reply: WatchTopologyWorkerProtocol.Reply) => {
      if ("id" in reply) {
        const waiting = this.pending.get(reply.id);
        if (waiting === undefined) return;
        this.pending.delete(reply.id);
        // The worker serializes thrown values; restore them so callers
        // receive an Error with its message, stack and causes.
        if (reply.ok) waiting.resolve();
        else waiting.reject(restoreCompilerError(reply.error));
        return;
      }
      switch (reply.event) {
        case "input":
          this.observedMembershipRevision = reply.membershipRevision;
          this.callbacks.onInputChange(reply.change);
          break;
        case "topology":
          this.observedMembershipRevision = reply.membershipRevision;
          this.callbacks.onTopologyChange();
          break;
        case "candidates":
          void this.answer(reply.question, reply.paths);
          break;
        case "debug":
          if (this.callbacks.onDebug !== undefined)
            this.callbacks.onDebug(reply.text);
          else process.stdout.write(reply.text);
          break;
        case "error":
          this.callbacks.onError(
            reply.location,
            restoreCompilerError(reply.error),
          );
          break;
        case "roots":
          this.callbacks.onProjectInputWatchRoots?.(reply.roots);
          break;
        case "unavailable":
          this.callbacks.onProjectInputWatchUnavailable?.(reply.roots);
          break;
      }
    });
    this.worker.on("error", (error) => this.fail(error));
    this.exited = new Promise<void>((resolve) => {
      this.worker.once("exit", (code) => {
        if (
          this.closing === undefined ||
          this.pending.size !== 0 ||
          (code !== 0 && !this.terminating)
        )
          this.fail(
            new Error(`ttsc: watch topology worker exited with code ${code}`),
          );
        resolve();
      });
    });
  }

  /** Latest membership revision delivered by this worker. */
  public get membershipRevision(): number {
    return this.observedMembershipRevision;
  }

  /**
   * Reconcile actual compiler membership and wait for its publication. A
   * completed build's own report of the root project's Program travels as
   * `programFiles`, so the core lists only what nothing reported (#1865). With
   * an expected revision, a newer membership or config notification supersedes
   * the report and already schedules another build. A caller that starts a
   * reporting build right after this refresh passes the `"reportFollows"` mode,
   * so the re-resolution after registration, and a root project's first
   * membership, wait for that report (#2016). A report applied at its revision
   * carries the time that revision began, which precedes the build's reads. A
   * refresh without a report lists the current state, so it applies whatever
   * the revision; after a build that threw, the `"reportFailed"` mode lists
   * only while something still waits for a report.
   *
   * @evidence contracts/common.md#principled-implementation The worker compares the expected revision against its own notifications even if a callback is still in flight. On a match it executes the core's refresh before replying, using any supplied list from the actual build.
   * @evidence contracts/common.md#clear-and-simple-design This operation frames one refresh and delegates transport correlation to request.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Membership still comes from the core's native compiler-input reader.
   * @evidence contracts/common.md#meaningful-documentation Prose states the membership and publication boundary and which notification supersedes a build's report.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The method frames data and passes paths unchanged. The worker and core own native execution.
   * @evidence contracts/performance.md#efficient-algorithms Framing adds one pending entry and cloning visits the reported path text. The worker checks one scalar before the core can list, traverse or hash.
   * @evidence contracts/performance.md#reuse-equivalent-work An accepted compiler report replaces a listing. A superseded refresh performs neither operation because the newer notification owns another cycle.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Correlation remains live until reply or worker failure; no deadline is imposed.
   */
  public refresh(
    notify: boolean,
    programFiles?: readonly string[],
    expectedMembershipRevision?: number,
    mode?: "reportFailed" | "reportFollows",
  ): Promise<void> {
    return this.request({
      expectedMembershipRevision,
      method: "refresh",
      notify,
      ...(programFiles === undefined ? {} : { programFiles }),
      ...(mode === undefined ? {} : { mode }),
    });
  }

  /**
   * Capture plugin source baselines before reading or building, and transfer
   * the generated workspace's existing evidence after Go reports it.
   *
   * @evidence contracts/common.md#principled-implementation Awaited completion follows the core's baseline capture and preserves the supplied record store's separability references through structured cloning.
   * @evidence contracts/common.md#clear-and-simple-design One publication carries inputs and their existing proof store together.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The actual content identity owner still judges every record; transport invents no digest or metadata equivalence.
   * @evidence contracts/common.md#meaningful-documentation Prose states the required pre-build ordering.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths and bigint maps are cloned as data; the core owns native interpretation.
   * @evidence contracts/performance.md#efficient-algorithms Framing is fixed structural work and cloning visits input paths and record references; digest and registration work stays with the core.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each publication reaches the core, which owns baseline and listing reuse premises.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Publication data and one pending correlation remain live through completion or worker failure without a size or deadline cap.
   */
  public setExtraInputs(
    inputs: readonly string[],
    identities?: PluginContentIdentities.Store,
    workspace?: ITtscCompilerTransformation.ISuccess["workspaceInputs"],
    repairedWorkspaceAnchors?: readonly string[],
  ): Promise<void> {
    return this.request({
      method: "setExtraInputs",
      inputs,
      identities,
      workspace,
      repairedWorkspaceAnchors,
    });
  }

  /**
   * Capture rule-input baselines before the caller consumes those inputs.
   *
   * @evidence contracts/common.md#principled-implementation Completion follows actual declaration normalization, population capture and subscription reconciliation in the core.
   * @evidence contracts/common.md#clear-and-simple-design One operation carries the complete declared snapshot without splitting population and baseline ownership.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The core retains missing-path, alias and empty-population semantics; transport filters no inputs.
   * @evidence contracts/common.md#meaningful-documentation Prose states capture timing relative to consumption.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The snapshot crosses as data; the core owns filesystem identity and case policy.
   * @evidence contracts/performance.md#efficient-algorithms Cloning visits the snapshot's path text; matching, fingerprinting and registrations keep their owning core costs.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The core decides whether a publication is equivalent; transport reuses no earlier result.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Snapshot bytes and one pending correlation remain live until reply or worker failure without a population cap.
   */
  public setProjectInputs(inputs: ITtscProjectInputSnapshot): Promise<void> {
    return this.request({ method: "setProjectInputs", inputs });
  }

  /**
   * Wait for delivered topology work and its preceding callback messages.
   *
   * @evidence contracts/common.md#principled-implementation The worker's core barrier observes its scheduled owners, and callbacks sent before the completion reply arrive first on the same FIFO channel.
   * @evidence contracts/common.md#clear-and-simple-design One request exposes the core's complete queue ownership instead of duplicating queue flags here.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual queue completion replaces elapsed quiet-time estimates.
   * @evidence contracts/common.md#meaningful-documentation Prose identifies delivered work and callback ordering.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operation uses portable MessagePort ordering without a native path or process call.
   * @evidence contracts/performance.md#efficient-algorithms Fixed-size framing adds one correlation; the core checks flags per yielded turn and still pays its pending operations' costs.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each barrier observes current pending work rather than a previous receipt.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One request remains live until idle, close or failure; continuous new work can keep it pending without an implicit deadline.
   */
  public whenIdle(): Promise<void> {
    return this.request({ method: "whenIdle" });
  }

  /**
   * Close subscriptions and join the thread. Repeated calls share retirement;
   * close or worker failures remain rejection even after thread termination.
   *
   * @evidence contracts/common.md#principled-implementation Successful close follows core subscription release, outstanding barrier answers and actual worker exit; failed close terminates and joins the thread while preserving rejection.
   * @evidence contracts/common.md#clear-and-simple-design One retained promise owns idempotent shutdown and finishClose owns its two retirement paths.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Shutdown joins actual thread exit rather than treating a posted close as completion.
   * @evidence contracts/common.md#meaningful-documentation Prose states joined completion, repeated-call sharing and failure retention.
   * @evidence contracts/portability.md#os-neutral-implementation Node's supported worker exit and termination APIs own thread retirement; the core owns backend subscription closure.
   * @evidence contracts/performance.md#efficient-algorithms One close message and shared promise add fixed structural work; subscription traversal, outstanding replies and thread retirement retain delegated costs.
   * @evidence contracts/performance.md#reuse-equivalent-work Every repeated close shares this lifetime's single retirement result, including rejection.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Closure rejects new requests and joins the worker; pending requests settle by replies or terminal failure. Native FSEvents stop errors are suppressed by its existing backend, so thread joining alone cannot certify that optional binding's physical cleanup.
   */
  public close(): Promise<void> {
    this.closing ??= this.finishClose();
    return this.closing;
  }

  /**
   * Put one of the worker's membership questions to the launcher. A launcher
   * without a host to ask, or whose host failed, does not know.
   */
  private async answer(
    question: number,
    paths: readonly string[],
  ): Promise<void> {
    let answer: WatchMembershipAnswer = "unknown";
    try {
      answer =
        (await this.callbacks.onMembershipCandidates?.(paths)) ?? "unknown";
    } catch {
      // The worker lists the Program itself.
    }
    // A closing or failed worker waits for no answer.
    if (this.failed || this.closing !== undefined) return;
    await this.request({ method: "answerCandidates", question, answer }).catch(
      () => {},
    );
  }

  private async finishClose(): Promise<void> {
    try {
      await this.request({ method: "close" });
    } catch (error) {
      this.terminating = true;
      await this.worker.terminate();
      await this.exited;
      throw error;
    }
    await this.exited;
    if (this.failed) throw this.failure;
  }

  private request(
    operation: WatchTopologyWorkerProtocol.Operation,
  ): Promise<void> {
    if (this.failed) return Promise.reject(this.failure);
    if (this.closing !== undefined)
      return Promise.reject(new Error("ttsc: watch topology is closing"));
    const id = ++this.sequence;
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, { reject, resolve });
      try {
        this.worker.postMessage({ ...operation, id });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.failure = error;
    for (const waiting of this.pending.values()) waiting.reject(error);
    this.pending.clear();
    this.callbacks.onFailure(error);
  }
}
