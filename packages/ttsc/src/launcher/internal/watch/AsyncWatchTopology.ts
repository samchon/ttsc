import path from "node:path";

import type { ResidentCheckLookups } from "../../../compiler/internal/ResidentCheckLookups";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { afterDelay } from "../../../internal/afterDelay";
import { restoreCompilerError } from "../../../internal/restoreCompilerError";
import { startResidentWorker } from "../../../internal/startResidentWorker";
import type { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import type { ITtscCompilerDiagnostic } from "../../../structures/ITtscCompilerDiagnostic";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import { HostProcessStart } from "../../../system/process/HostProcessStart";
import { attemptEach } from "../../../system/process/attemptEach";
import type { WatchInputChange } from "./WatchInputChange";
import type { WatchMembershipAnswer } from "./WatchMembershipAnswer";
import type { WatchTopologyWorkerProtocol } from "./WatchTopologyWorkerProtocol";
import { changedBeforeRead } from "./planCompilerDirectoryWatchEvent";
import { unresolvedImportsOf } from "./unresolvedImportsOf";

/**
 * How long after a build an edit made during it may still be undelivered. A
 * file restored within this time can share one notification with that edit, and
 * only the restored state is then seen.
 */
const UNDELIVERED_EDIT_MS = 1_000;

/**
 * How far `Date.now()` can lie behind the time of a file written just before.
 *
 * On Windows it counts on from a system time that is renewed once per clock
 * tick, every 15.6 ms, while a file gets the precise time. Everywhere it drops
 * the fraction of a millisecond that a file time keeps.
 */
const CLOCK_LAG_MS = 17;

/** How long the first build waits that nobody knows to be needed. */
const FIRST_DOUBT_MS = 1_000;

/** The longest delay of a Node timer; a longer one would end at once. */
const LONGEST_DELAY_MS = 2 ** 31 - 1;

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
 * Consecutive edits may share a message. Each path still retires its own
 * pending rewrites and requests its own change, even if a listener throws.
 *
 * A build can write its own inputs. One that does so in every build asks for
 * ever later builds, with equal bytes (samchon/ttsc#2884) as with others
 * (samchon/ttsc#3903).
 *
 * @evidence contracts/common.md#principled-implementation One worker owns topology decisions on cloned options while callbacks stay in the launcher. One FIFO channel orders notifications before correlated completion replies, and the worker checks a build report against the revision it observed.
 * @evidence contracts/common.md#clear-and-simple-design The facade separates option capture, reply dispatch and worker lifetime; the synchronous core retains filesystem policy and watcher ownership.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Existing native case observations, compiler membership and content proofs remain authoritative. The explicit worker factory supplies transport without replacing globals, and the default starts the actual packaged CommonJS entry without a synchronous barrier or metadata shortcut.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains off-thread cost, baseline-before-build ordering, FIFO replies and lifetime failures; constructor prose identifies data capture, callback ownership and the optional factory.
 * @evidence contracts/portability.md#os-neutral-implementation Native joins locate the packaged CommonJS entry, and the supported module bootstrap loads it through createRequire while retaining Node-owned inherited execution options and loader hooks. Structured cloning preserves maps and bigint device references; SidecarEnvironment merges native environment names before startup.
 * @evidence contracts/performance.md#efficient-algorithms One thread serves the topology lifetime. Construction copies fixed option references before cloning, with costs for option/environment bytes and module initialization; each operation clones its publication bytes and adds one pending entry while the core retains native costs.
 * @evidence contracts/performance.md#reuse-equivalent-work The worker retains current registrations, listing premises and baselines. A build's reported list is reusable only against the membership revision the launcher captured before running it. An edit replaces pending rewrite work for that compiler path by key. A reload covers all paths in one pass.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One referenced worker, listeners, exit promise and uncapped pending map belong to the facade; creation failure precedes ownership transfer. Replies prune entries and failure rejects all entries. Rewrite questions share a record per path until answered, covered or stopped. Outstanding host promises can still retain their continuations. Close joins worker exit after native subscription close; failed close terminates and joins the thread while retaining error. Requests have no implicit deadline.
 */
export class AsyncWatchTopology {
  private readonly worker: WatchTopologyWorkerProtocol.Endpoint;
  private readonly exited: Promise<void>;
  private readonly pending = new Map<
    number,
    { resolve(): void; reject(error: unknown): void }
  >();
  private sequence = 0;
  private observedMembershipRevision = 0;
  /**
   * How far changes that were left to a later build moved the worker's
   * revision. The launcher's own revision leaves them out, so the report of the
   * running build still applies.
   */
  private deferredMoves = 0;
  /**
   * The build started last, in epoch milliseconds. One that may only have
   * repeated a result keeps the start of the last build that surely read.
   */
  private build:
    | { endedAt?: number; sequence: number; startedAt: number }
    | undefined;
  /**
   * The last build during which each file was rewritten with equal bytes, or
   * during which an input that a load names changed, by `doubtKey`.
   */
  private readonly rewrites = new Map<string, number>();
  /** Questions about a file since the last request that covered it (#3267). */
  private readonly questions = new Map<string, { pending: number }>();
  private readonly rewriteWaiters = new Set<() => void>();
  /** Close may cancel a question before the worker replies to an idle request. */
  private interruptedRewrites = false;
  /**
   * The files nobody could tell about, by `doubtKey`, each with the delay of
   * its last request and what cancels that request, or the build it asked for
   * once it was made.
   */
  private readonly doubts = new Map<
    string,
    { change: WatchInputChange; delay: number; next: (() => void) | number }
  >();
  /** The worker's last list, or a withdrawal still waiting for delivery. */
  private reported: readonly string[] | "withdrawn" | undefined;
  private failure: unknown;
  private failed = false;
  private terminating = false;
  private closing: Promise<void> | undefined;

  /**
   * Capture data options and start the worker; callbacks remain caller-owned.
   * The optional factory supplies the worker transport, such as a connection to
   * a thread other topologies share (`SharedWatchTopologyThread`). `delay`
   * makes the later requests for builds that nobody knows to be needed.
   */
  public constructor(
    options: WatchTopologyWorkerProtocol.Options,
    private readonly callbacks: WatchTopologyWorkerProtocol.Callbacks,
    createWorker: (
      options: WatchTopologyWorkerProtocol.Options,
    ) => WatchTopologyWorkerProtocol.Endpoint = (selected) =>
      startResidentWorker(
        path.join(__dirname, `watchTopologyWorker${path.extname(__filename)}`),
        {
          env: SidecarEnvironment.merge(process.env, selected.env),
          workerData: HostProcessStart.handOn({ options: selected }),
        },
      ),
    private readonly delay: typeof afterDelay = afterDelay,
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
      reportRoots: callbacks.onProjectInputWatchRoots !== undefined,
      tsconfig,
    });
    this.worker.on("message", (reply: WatchTopologyWorkerProtocol.Reply) => {
      if ("id" in reply) {
        const waiting = this.pending.get(reply.id);
        if (waiting === undefined) return;
        this.pending.delete(reply.id);
        // Told in the order of the port, ahead of the caller that waits.
        if (reply.ok && reply.covered) this.callbacks.onCovered?.();
        if (reply.ok && reply.compared !== undefined)
          this.callbacks.onCompared?.(reply.compared);
        // The worker serializes thrown values; restore them so callers
        // receive an Error with its message, stack and causes.
        if (reply.ok) waiting.resolve();
        else waiting.reject(restoreCompilerError(reply.error));
        return;
      }
      switch (reply.event) {
        case "input": {
          const moved =
            reply.membershipRevision - this.observedMembershipRevision;
          this.observedMembershipRevision = reply.membershipRevision;
          if (this.repeats(reply.change, reply.changedAt, reply.seenAt))
            this.deferredMoves += moved;
          else this.requestNow(reply.change);
          break;
        }
        case "edits":
          this.observedMembershipRevision = reply.membershipRevision;
          attemptEach(reply.paths, (path) =>
            this.requestNow({ kind: "compiler", path }),
          );
          break;
        case "topology":
          this.observedMembershipRevision = reply.membershipRevision;
          this.coverRewrites();
          this.callbacks.onTopologyChange();
          break;
        case "candidates":
          void this.answer(reply.question, reply.paths);
          break;
        case "lookups":
          void this.answerLookups(reply.question);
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
            reply.reload,
          );
          break;
        case "rewrite":
          this.decideRewrite(reply.change, reply.changedAt, reply.seenAt);
          break;
        case "failure":
          this.fail(restoreCompilerError(reply.error));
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
        try {
          if (
            this.closing === undefined ||
            this.pending.size !== 0 ||
            (code !== 0 && !this.terminating)
          )
            this.fail(
              new Error(`ttsc: watch topology worker exited with code ${code}`),
            );
        } finally {
          // A throwing failure callback cannot undo the exit (#3220).
          resolve();
        }
      });
    });
  }

  /**
   * Latest membership revision delivered by this worker, without the moves of
   * changes that were left to a later build.
   */
  public get membershipRevision(): number {
    return this.observedMembershipRevision - this.deferredMoves;
  }

  /**
   * Note that a build starts reading now. Its report then tells the files that
   * changed after its reads from those it read as they are, and a file restored
   * to its former bytes while it runs requests one more build, since it may
   * have read what stood between (samchon/ttsc#2305, samchon/ttsc#2306).
   *
   * @param mayRepeat Whether the build may answer with an earlier result and
   *   read nothing. The start of the last build that surely read then stands,
   *   or a file restored since would count as read (samchon/ttsc#2924).
   * @returns The membership revision the build's report has to match.
   * @evidence contracts/common.md#principled-implementation The start is taken before the caller's build reads anything, on the clock file times are compared with; a build that may read nothing does not move it. The revision is the one delivered at that moment.
   * @evidence contracts/common.md#clear-and-simple-design One call pairs the two facts every report needs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The time belongs to the actual build rather than to an earlier notification.
   * @evidence contracts/common.md#meaningful-documentation Prose states both uses of the start, when an earlier one stands and the return value.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The method reads the clock and no native path.
   * @evidence contracts/performance.md#efficient-algorithms It visits the files rewritten during the last two builds, normally none.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The method reuses no result.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One build record is kept. Rewrites older than the previous build are dropped here, and so is a file in doubt whose requested build passed without another rewrite.
   */
  public beginBuild(mayRepeat = false): number {
    const sequence = (this.build?.sequence ?? 0) + 1;
    for (const [file, last] of this.rewrites)
      if (last < sequence - 1) this.rewrites.delete(file);
    for (const [file, { next }] of this.doubts)
      if (typeof next === "number" && next < sequence - 1)
        this.doubts.delete(file);
    const read = mayRepeat ? this.build?.startedAt : undefined;
    this.build = { sequence, startedAt: read ?? Date.now() };
    return this.membershipRevision;
  }

  /**
   * Note that the build started last has read everything it reads.
   *
   * @evidence contracts/common.md#principled-implementation A file rewritten later was not read between its two states, so the end bounds which rewrites concern the build.
   * @evidence contracts/common.md#clear-and-simple-design It completes the record beginBuild opened.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A caller that never reports an end keeps every later rewrite as one of a running build.
   * @evidence contracts/common.md#meaningful-documentation The summary states when to call it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The method reads the clock and no native path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The method stores one number.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The method reuses no result.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The method retains nothing beyond the build record.
   */
  public endBuild(): void {
    if (this.build !== undefined) this.build.endedAt ??= Date.now();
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
   * A change that was left to a later build supersedes no report, since no
   * other build follows at once (samchon/ttsc#3903). A report that crossed such
   * a change on its way is posted again.
   *
   * A resident host hands out one array until a member moves, so the array the
   * worker received last is not cloned again (#2840). A caller must therefore
   * never change an array it reported. An empty array withdraws both copies and
   * asks for a listing. Omission asks for a listing but keeps both copies.
   *
   * @evidence contracts/common.md#principled-implementation The worker compares the expected revision against its own notifications even if a callback is still in flight. On a match it executes the core's refresh before replying, using any supplied list from the actual build.
   * @evidence contracts/common.md#clear-and-simple-design This operation frames one refresh and delegates transport correlation to request.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Membership still comes from the core's native compiler-input reader.
   * @evidence contracts/common.md#meaningful-documentation Prose states the membership and publication boundary and which notification supersedes a build's report.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The method frames data and passes paths unchanged. The worker and core own native execution.
   * @evidence contracts/performance.md#efficient-algorithms Framing adds one pending entry, and cloning visits the reported path text only of an array the worker does not hold. The worker checks one scalar before the core can list, traverse or hash. A report is posted again only for a change that arrived before its reply.
   * @evidence contracts/performance.md#reuse-equivalent-work An accepted compiler report replaces a listing. A superseded refresh performs neither operation because the newer notification owns another cycle. A repeated post sends no list, since the worker holds it.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Correlation remains live until reply or worker failure. One reported array survives until replacement, withdrawal or shutdown. A refused withdrawal retries on the next listing.
   */
  public async refresh(
    notify: boolean,
    programFiles?: readonly string[],
    expectedMembershipRevision?: number,
    mode?: "reportFailed" | "reportFollows",
  ): Promise<void> {
    for (;;) {
      const moves = this.deferredMoves;
      const operation: WatchTopologyWorkerProtocol.Operation = {
        expectedMembershipRevision:
          expectedMembershipRevision === undefined
            ? undefined
            : expectedMembershipRevision + moves,
        method: "refresh",
        notify,
        ...(mode === undefined ? {} : { mode }),
      };
      if (programFiles?.length) {
        operation.programFiles =
          programFiles === this.reported ? "unchanged" : programFiles;
        operation.startedAt = this.build?.startedAt;
      } else {
        // Drop the array now. If posting fails, the next listing still has to
        // tell the worker to release its copy (#3522).
        if (programFiles !== undefined && this.reported !== undefined)
          this.reported = "withdrawn";
        if (this.reported === "withdrawn") operation.programFiles = "withdrawn";
      }
      await this.request(operation);
      // A change that was still on its way here can have refused the report. No
      // build follows it at once, so the report is posted again.
      if (
        !programFiles?.length ||
        moves === this.deferredMoves ||
        this.closing !== undefined
      )
        return;
    }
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
   * Follow the files that decided the plugin descriptors, before the load reads
   * on (samchon/ttsc#3937).
   *
   * @param inputs Absolute paths without repetition.
   * @param since When that load began, before it read them.
   * @evidence contracts/common.md#principled-implementation Completion follows the core's registration, so an edit made after it is heard. The start of the load tells one made before.
   * @evidence contracts/common.md#clear-and-simple-design One operation carries the names of one load.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The core decides what moved; transport drops no name.
   * @evidence contracts/common.md#meaningful-documentation Prose states whose files are meant and when they are followed.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The names cross as data.
   * @evidence contracts/performance.md#efficient-algorithms Cloning visits the path text once per load.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The core compares equal sets.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One pending correlation is kept until the reply or worker failure.
   */
  public setDescriptorInputs(
    inputs: readonly string[],
    since: number,
  ): Promise<void> {
    return this.request({ method: "setDescriptorInputs", inputs, since });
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
   * Report which imports the build that just ended could not resolve, after its
   * membership was refreshed. The reply waits neither for the sources, which
   * the core reads after it, nor for the compiler, which it asks in the
   * background (samchon/ttsc#2231).
   *
   * @evidence contracts/common.md#principled-implementation Every completed build's diagnostics are reported, so the core learns when an import appears, stays or leaves.
   * @evidence contracts/common.md#clear-and-simple-design The diagnostics are reduced here to the one text the core compares.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The core still asks the compiler where it looked.
   * @evidence contracts/common.md#meaningful-documentation Prose states when to call it and what the reply does not wait for.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The text crosses as data.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the diagnostics and one message per completed build, empty or not, since the core also looks for imports no diagnostic names.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The core compares equal reports.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One pending correlation is kept.
   */
  public followUnresolvedImports(
    diagnostics: readonly ITtscCompilerDiagnostic[],
  ): Promise<void> {
    return this.request({
      method: "followUnresolvedImports",
      imports: unresolvedImportsOf(diagnostics),
    });
  }

  /**
   * Receive queued changes from the worker (#3261).
   *
   * One check phase lets the current batch finish even during continuous edits.
   * Later notifications and outstanding host answers can still request builds.
   *
   * While the caller holds a loss, the worker also compares every input with
   * what it last read, so the batch names what no watch told
   * (samchon/ttsc#3905).
   *
   * @evidence contracts/common.md#principled-implementation The worker queues its reply behind deferred decisions. FIFO delivery places their notifications before the reply. The same order places what a comparison found before its answer.
   * @evidence contracts/common.md#clear-and-simple-design The launcher needs one delivery boundary before it drains the batch.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No elapsed time certifies that an edit has been delivered.
   * @evidence contracts/common.md#meaningful-documentation The comment distinguishes queued decisions from later work.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operation uses only the worker port.
   * @evidence contracts/performance.md#efficient-algorithms One round trip and one check phase per scheduled batch. Worker backlog can delay the reply. Only a standing loss adds one comparison.
   * @evidence contracts/performance.md#reuse-equivalent-work The pending batch shares this request until it starts.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The request leaves the pending map on reply, posting error or worker failure. Close joins outstanding replies.
   */
  public flushNotifications(): Promise<void> {
    return this.request({
      method: "flushNotifications",
      ...(this.callbacks.mayMissChanges?.() === true ? { compare: true } : {}),
    });
  }

  /**
   * Wait for delivered topology work and its preceding callback messages, and
   * for the rewrite questions a newer edit has not covered. A build requested
   * for later, because nobody could answer such a question, is not waited for.
   * A request accepted before close can still succeed. It rejects if close
   * interrupted a rewrite or the worker failed. A late host answer cannot
   * affect the watch (#3115, #3267).
   *
   * @evidence contracts/common.md#principled-implementation The worker's core barrier observes its scheduled owners, and callbacks sent before the completion reply arrive first on the same FIFO channel.
   * @evidence contracts/common.md#clear-and-simple-design Callers check the same terminal state after the worker reply and after each wake. Only close knows whether it canceled a live rewrite.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual queue completion replaces elapsed quiet-time estimates.
   * @evidence contracts/common.md#meaningful-documentation Prose identifies delivered work and callback ordering.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operation uses portable MessagePort ordering without a native path or process call.
   * @evidence contracts/performance.md#efficient-algorithms Each caller adds one correlation and at most one active rewrite waiter. The last answer or covering edit wakes those waiters in one pass.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each barrier observes current pending work rather than a previous receipt.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One request remains live until idle, close or failure; continuous new work can keep it pending without an implicit deadline.
   */
  public async whenIdle(): Promise<void> {
    await this.request({ method: "whenIdle" });
    for (;;) {
      if (this.failed) throw this.failure;
      if (this.interruptedRewrites)
        throw new Error("ttsc: watch topology is closing");
      if (this.questions.size === 0) return;
      await new Promise<void>((resolve) => {
        this.rewriteWaiters.add(resolve);
      });
    }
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
    if (this.closing !== undefined) return this.closing;
    this.interruptedRewrites = this.questions.size !== 0;
    this.reported = undefined;
    this.stopRewrites();
    this.closing = this.finishClose();
    return this.closing;
  }

  /**
   * Request one more build when a file was restored to its former bytes while a
   * build ran, which may have read what stood between.
   *
   * A build can rewrite one of its own inputs with equal bytes every time it
   * runs, as a code generator does. A file also rewritten during the build
   * before therefore requests nothing by itself, or the watch would never rest.
   * It does when a host holds another text of it (samchon/ttsc#2881), and later
   * when nobody can tell (samchon/ttsc#2884).
   *
   * The clock of a server can be behind or ahead of this one. `seenAt` alone
   * therefore proves that the writing came before the build, and only both
   * times together prove that it came after.
   */
  private decideRewrite(
    change: WatchInputChange,
    changedAt: number,
    seenAt: number = changedAt,
  ): void {
    if (this.failed || this.closing !== undefined) return;
    const build = this.build;
    if (
      build === undefined ||
      change.path === undefined ||
      !fellInto(build, changedAt, seenAt, UNDELIVERED_EDIT_MS)
    )
      return;
    const last = this.rewrites.get(change.path);
    this.rewrites.set(change.path, build.sequence);
    if (last === undefined || last < build.sequence - 1) {
      this.requestNow(change);
      return;
    }
    void this.reconsider(change, change.path, build.sequence).catch(
      (error: unknown) => this.fail(error),
    );
  }

  /**
   * Whether a changed input is left to a later build, because it also changed
   * during the build before.
   *
   * The load of a build can write a file that a plugin or a package names, and
   * other bytes each time. A build at once for every such change would never
   * let the watch rest (samchon/ttsc#3903). Nothing tells that change from an
   * edit, so none is dropped. The later request comes after the delays of a
   * rewrite that nobody can tell about. An edit outside a build is requested at
   * once, as is every input without a time.
   */
  private repeats(
    change: WatchInputChange,
    changedAt?: number,
    seenAt: number | undefined = changedAt,
  ): boolean {
    const { build } = this;
    if (
      this.failed ||
      this.closing !== undefined ||
      build === undefined ||
      change.path === undefined ||
      changedAt === undefined ||
      seenAt === undefined ||
      !fellInto(build, changedAt, seenAt, CLOCK_LAG_MS)
    )
      return false;
    const key = doubtKey(change, change.path);
    const last = this.rewrites.get(key);
    this.rewrites.set(key, build.sequence);
    const next = this.doubts.get(key)?.next;
    // A second change during one build follows the answer to the first.
    if (
      last !== build.sequence - 1 &&
      (next === undefined ||
        (typeof next === "number" && next < build.sequence))
    )
      return false;
    this.requestLater(change, key, build.sequence);
    return true;
  }

  /**
   * Decide a rewrite that fell into `build` as one had into the build before.
   * Only a proof that the build read the present text requests nothing. A
   * config is read by this process and by the hosts, each for itself, so no
   * host can prove it for all.
   */
  private async reconsider(
    change: WatchInputChange,
    file: string,
    build: number,
  ): Promise<void> {
    if (change.kind !== "compiler") {
      this.requestLater(change, file, build);
      return;
    }
    let group = this.questions.get(file);
    if (group === undefined) {
      group = { pending: 0 };
      this.questions.set(file, group);
    }
    ++group.pending;
    let answer: WatchMembershipAnswer = "unknown";
    try {
      answer = (await this.callbacks.onRepeatedRewrite?.(file)) ?? "unknown";
    } catch {
      // Nobody can tell, as without a host.
    }
    // A new question for this same path can already belong to another edit.
    if (this.questions.get(file) !== group) return;
    if (--group.pending === 0) this.questions.delete(file);
    if (answer === "moved") this.requestNow(change);
    else if (answer === "unknown") this.requestLater(change, file, build);
    this.wakeRewriteWaiters();
  }

  /** Request a build, retiring any earlier request it already covers. */
  private requestNow(change: WatchInputChange): void {
    this.coverRewrites(change);
    this.callbacks.onInputChange(change);
  }

  /**
   * A topology change or a selection reload reads every input. Otherwise a
   * named compiler edit covers just that file, and cannot replace a reload. A
   * project rule's own notification does not prove a compiler read.
   *
   * When one delayed reload serves several generators, credit each with the
   * build it asked for so they keep their backoff together (#2884, #3267).
   */
  private coverRewrites(
    change?: WatchInputChange,
    requestedBuild?: number,
  ): void {
    if (this.questions.size === 0 && this.doubts.size === 0) return;
    if (change?.kind === "project") {
      if (requestedBuild === undefined && change.path !== undefined)
        this.dropDoubt(doubtKey(change, change.path));
      return;
    }
    if (change?.kind === "compiler" && change.path !== undefined) {
      this.questions.delete(change.path);
      if (
        requestedBuild === undefined &&
        this.doubts.get(change.path)?.change.kind === "compiler"
      )
        this.dropDoubt(change.path);
    } else {
      if (change?.kind === "compiler" && change.invalidate) return;
      this.questions.clear();
      for (const [file, doubt] of this.doubts) {
        if (typeof doubt.next !== "function") continue;
        doubt.next();
        if (requestedBuild === undefined) this.doubts.delete(file);
        else doubt.next = requestedBuild;
      }
    }
    this.wakeRewriteWaiters();
  }

  private wakeRewriteWaiters(): void {
    if (this.questions.size !== 0 || this.rewriteWaiters.size === 0) return;
    for (const wake of this.rewriteWaiters) wake();
    this.rewriteWaiters.clear();
  }

  /**
   * Request a build after a delay, for a file rewritten during `build` that
   * nobody can tell about, or for an input that `repeats`.
   *
   * The delay doubles when the build requested last for the file met the
   * rewrite. A generator that runs inside every build then costs ever fewer of
   * them, and the last rewrite from outside is followed by a build that it does
   * not touch. Other builds count for nothing, or ordinary edits would lengthen
   * the delay without limit.
   *
   * A request stands across unrelated edits. A resident host reads only the
   * files it is told about.
   */
  private requestLater(
    change: WatchInputChange,
    file: string,
    build: number,
  ): void {
    const last = this.doubts.get(file);
    if (typeof last?.next === "function") {
      // The request that waits still has to ask for a new Program.
      if (change.kind !== "compiler")
        last.change =
          last.change.invalidate === true
            ? { ...change, invalidate: true }
            : change;
      return;
    }
    if (
      typeof last?.next === "number" &&
      last.next > build &&
      (change.kind === "compiler" || last.change.kind !== "compiler") &&
      (change.invalidate !== true || last.change.invalidate === true)
    )
      return;
    const delay =
      last?.next === build
        ? Math.min(last.delay * 2, LONGEST_DELAY_MS)
        : FIRST_DOUBT_MS;
    const cancel: () => void = this.delay(() => {
      const doubt = this.doubts.get(file);
      if (doubt?.next !== cancel) return;
      doubt.next = this.build!.sequence + 1;
      this.coverRewrites(doubt.change, doubt.next);
      this.callbacks.onInputChange(doubt.change);
    }, delay);
    this.doubts.set(file, { change, delay, next: cancel });
  }

  /** Forget what nobody could tell about a file, and the build it waits for. */
  private dropDoubt(file: string): void {
    const doubt = this.doubts.get(file);
    if (typeof doubt?.next === "function") doubt.next();
    this.doubts.delete(file);
  }

  private stopRewrites(): void {
    this.questions.clear();
    this.wakeRewriteWaiters();
    for (const file of this.doubts.keys()) this.dropDoubt(file);
    this.rewrites.clear();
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
    return this.deliver({ method: "answerCandidates", question, answer });
  }

  /**
   * Put the worker's question about unresolved imports to the launcher. Without
   * an answer the worker starts the compiler.
   */
  private async answerLookups(question: number): Promise<void> {
    let answer: ResidentCheckLookups | undefined;
    try {
      answer = await this.callbacks.onUnresolvedLookups?.();
    } catch {
      // The compiler tells the places instead.
    }
    return this.deliver({ method: "answerLookups", question, answer });
  }

  /**
   * Even a fallback must reach the worker to release its idle barrier. Closing
   * the topology releases that barrier independently (#3129).
   */
  private async deliver(
    operation: Extract<
      WatchTopologyWorkerProtocol.Operation,
      { method: "answerCandidates" | "answerLookups" }
    >,
  ): Promise<void> {
    if (this.failed || this.closing !== undefined) return;
    try {
      await this.request(operation);
    } catch (error) {
      if (this.closing === undefined) this.fail(error);
    }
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
        if (
          operation.method === "refresh" &&
          operation.programFiles !== undefined &&
          operation.programFiles !== "unchanged"
        )
          this.reported =
            operation.programFiles === "withdrawn"
              ? undefined
              : operation.programFiles;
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
    this.reported = undefined;
    this.stopRewrites();
    for (const waiting of this.pending.values()) waiting.reject(error);
    this.pending.clear();
    this.callbacks.onFailure(error);
  }
}

/**
 * Whether a file changed while a build ran, or at most `slack` milliseconds
 * after it. Both times are those of `onRewrite`.
 */
function fellInto(
  build: { endedAt?: number; startedAt: number },
  changedAt: number,
  seenAt: number,
  slack: number,
): boolean {
  return (
    !changedBeforeRead(seenAt, build.startedAt) &&
    (build.endedAt === undefined ||
      Math.min(changedAt, seenAt) <= build.endedAt + slack)
  );
}

/**
 * The key of a file in doubt. A file can be a source and an input of a project
 * rule at once. A change of the one asks for nothing that the other needs.
 */
function doubtKey(change: WatchInputChange, file: string): string {
  return change.kind === "project" ? `${file}\0project` : file;
}
