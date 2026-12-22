import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";
import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";

/**
 * A watching build session's input-observation boundary, which requests host
 * invalidation by moving signal files (`openHostWatchBridge`). A move
 * is not itself proof that the host observed or rebuilt that project.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Sequence capture, input registration and owed-state queries represent the
 *   delivery/change race; compile dependency reports distinguish watched records.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One session boundary exposes record ownership without leaking watcher/timer maps.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The bridge signals through its own files rather than modifying host watchers.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native member paragraphs explain capture timing, persistence and retry scope;
 *   documented members and tags are separated per documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Record/input arguments and dependency callbacks carry absolute native
 *   spellings handed to the host; sequence tokens and pass windows are separate
 *   from native timestamps. The implementing observer owns actual case/path
 *   capability and reproof; this boundary does not infer them from an OS name.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   This boundary organizes capture/query/registration/lifecycle operations.
 *   Record scans, timer scheduling and input condition proofs are selected and
 *   costed by openHostWatchBridge and its observer, not by this representation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Immutable delivery arrays/tokens permit the implementation's registration
 *   reuse; this shape supplies no independent cache key or validity mechanism.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   openHostWatchBridge owns records, retry timers and its observer; the close
 *   member specifies cleanup attempts and persisted-file behavior. This shape
 *   does not independently acquire those resources or bound their populations.
 */
export interface HostWatchBridge {
  /**
   * The current change sequence, taken before a compile so registration can
   * tell what changed during it.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The observer sequence captured before delivery relates registered evidence
   *   to changes during the pass instead of treating late delivery as current.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One scalar exposes the pass boundary without leaking event storage.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   A real change token replaces timing guesses about host watcher baselines.
   * @evidence contracts/common.md#meaningful-documentation
   *   The method states capture timing and reason with native tag/member spacing
   *   required by documentation guidance.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   The returned number is a monotone change sequence, not a native timestamp,
   *   path identity or filesystem capability.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   This scalar capture boundary selects no algorithm; openHostWatchBridge
   *   owns pass advancement and the observer's sequence read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Captures a pass token rather than sharing a computation across callers.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   The scalar result acquires no resource or retained population.
   */
  begin(): number;

  /**
   * Hear from the host that a file changed, before the build it starts for it.
   *
   * The bridge's own observer reports the same edit, but maybe only once that
   * build is running. The host has then served modules the edit reaches from
   * its cache and must build again (samchon/ttsc#2669). A file that is no input
   * of an observed project is ignored.
   *
   * @param file The changed file, as the host spells it.
   * @evidence contracts/common.md#principled-implementation
   *   The host's own report starts the same raise an observed event does, so
   *   both orders of arrival owe the same runs.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One path is enough; the generation decides which modules it reaches.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   An unknown file raises nothing instead of every module.
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment states when the call comes, what it saves and what it ignores.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   A native or forward-slash spelling resolves through the native path
   *   module before it is compared.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   The implementing bridge owns the scan of its registered inputs.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   A report is an event, not a reusable result.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   The report retains nothing; the bridge owns the runs it owes.
   */
  changed(file: string): void;

  /**
   * Attempt observer cleanup and drop every owed run. Backend close failures
   * are suppressed by the observer and are not certified as released. The
   * records and signals stay: a host's persistent cache holds them as
   * dependencies, and the next session proves them against the disk. A later
   * delivery can register inputs again on the observer's retained root.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Completion represents clearing bridge registrations/signals and attempting
   *   observer disposal. Persistent record files remain for host cache dependencies;
   *   completion does not certify a backend whose close threw.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One close boundary groups release rather than exposing each resource handle.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Keeping records preserves actual persistent-cache dependencies, not abandoned
   *   live watcher resources.
   * @evidence contracts/common.md#meaningful-documentation
   *   Native prose distinguishes observer release from persisted files, separated
   *   from tags and members per documentation guidance.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   This closure boundary carries no native spelling or capability value;
   *   observer disposal and record persistence are implemented by their owners.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   openHostWatchBridge owns clearing record/timer populations and delegating
   *   observer disposal; this member declares their completion boundary.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Disposal is a lifecycle effect, not a reusable computed result.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   The bridge implementation owns timers and observer handles. This member
   *   specifies when its cleanup attempt is complete, without owning the state.
   */
  close(): Promise<void>;

  /**
   * Hear that the build opened by {@link begin} ended. Runs still owed are asked
   * for from now until the next build begins.
   *
   * A host that knows what the build depends on reports it, and the bridge
   * forgets the modules it no longer holds. A host with several compilers opens
   * one bridge per compiler, and each takes every record of the tool directory
   * at its first pass. A compiler that depends on no file of a project would
   * never deliver what ends the schedule, so the bridge moves a signal of such
   * a project once per change and does not repeat it. A compile that comes to
   * depend on the project reads that move through its cache's snapshot.
   *
   * A host without that knowledge ran or asked for every module it holds. What
   * was owed before the build and is still owed belongs to a module outside its
   * graph, and is not asked for again. A module that returns to the graph is
   * asked about first ({@link owes}), or runs in every build.
   *
   * @param depends Whether the build depends on a record or signal, by the
   *   absolute path the host was handed.
   * @param completed False when the build failed before it reached every
   *   module. Only a change heard during it is then asked for again, since
   *   another build of the same state fails the same way.
   * @evidence contracts/common.md#principled-implementation
   *   The end of the build and its actual dependencies decide who is still
   *   asked. Neither proves watcher health.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One predicate transfers dependency knowledge without a bundler-specific graph type.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The predicate reports actual host dependencies rather than guessed compiler names.
   * @evidence contracts/common.md#meaningful-documentation
   *   Native paragraphs explain what each kind of host reports, and what a
   *   failed build leaves owed.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   The callback receives the absolute native file spelling delivered to
   *   the host. It must report dependencies in that representation; this member
   *   does not certify arbitrary alias equivalence or actual watcher health.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   The implementing bridge owns the scan of its modules and the caller's
   *   predicate cost; the signature selects no traversal strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Reports one completed host pass's dependencies rather than caching a
   *   result across later passes.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   The bridge owns retry timers and observed records; this callback contract
   *   transfers dependency knowledge without acquiring or retaining a handle.
   */
  compiled(depends?: (file: string) => boolean, completed?: boolean): void;

  /**
   * Whether the host has yet to run modules against a change: one of a project,
   * the one named or any the bridge observes, or exactly the named module.
   *
   * A module is named with the state its delivery was given by
   * {@link register}, which the host keeps with the module's output. Each change
   * that owes the module a run replaces the state. An output delivered under
   * another state is stale, whichever build delivered it last: several builds
   * of one plugin instance keep a cache each, and a failed build keeps the
   * cache of the one before it.
   *
   * Rollup applies a file's move to the build in progress and then keeps that
   * build's cache of the modules, so it loses a signal (samchon/ttsc#1460). It
   * asks through `shouldTransformCachedModule` instead, before it serves a
   * module from its cache. A false answer counts as a module served.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The module's answer compares the state its cached output was delivered
   *   under with the current one. A module this session never delivered has none
   *   and must run.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One query answers for a module, a project or the session without exposing
   *   the owed runs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The answer follows the changes that reach the module instead of forcing
   *   all cached modules to transform.
   * @evidence contracts/common.md#meaningful-documentation
   *   The paragraphs explain the state, why it is compared and which host asks.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   Record and module use the absolute native delivered spelling; the
   *   implementing bridge resolves both. The state is an opaque text.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   The implementation owns the lookups and native resolution; this member
   *   declares the query semantics rather than an algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Queries current state; it does not coordinate reusable work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   The implementing bridge owns the modules and their states, while this
   *   boolean result acquires no handle or history.
   */
  owes(
    record?: string,
    module?: { file: string; state?: string | undefined },
  ): boolean;

  /**
   * Replace the inputs observed for one project's record with a delivery's, as
   * the Vite serve watcher does for an importer. The registration answers the
   * run owed to the delivered module, and owes it again at once when the
   * delivery read a state a change since `startedAt` has left
   * (samchon/ttsc#1423). Without `startedAt`, every input is proven against the
   * disk now, which is how a record handed over at a build start, read from the
   * file rather than delivered, is taken (`refreshProjectRecordFiles`).
   *
   * @param delivery The module delivered, the file that runs it, what its
   *   generation says a change reaches and the digest that names the generation
   *   in every worker of a pool. Without it the registration speaks for the
   *   whole project, and every later change runs all of it.
   * @returns The state the module was delivered under, for {@link owes}, or
   *   `undefined` when it is owed a run already or no module was named.
   * @evidence contracts/common.md#principled-implementation
   *   Inputs and optional capture sequence replace the record's evidence; without
   *   a token the observer proves inputs now, while failed delivery retains recovery paths.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One replacement boundary keeps record identity and evidence together.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Registration settles then rechecks races instead of declaring a host signal answered
   *   solely because any module returned.
   * @evidence contracts/common.md#meaningful-documentation
   *   Native paragraphs explain capture-token omission and immediate re-signaling,
   *   with native tag/member spacing following documentation guidance.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   Record and input paths carry the native spellings delivered to the host;
   *   the implementing bridge resolves the record and delegates input identity
   *   and native condition reproof to its observer. startedAt is a sequence,
   *   not an OS timestamp or direct proof of unchanged input bytes.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   The implementing bridge and observer own registration/condition indexing
   *   and proof costs; the member defines their input transfer boundary.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   The implementation may share a delivery only for the same immutable input
   *   array and capture token when not failed; a changed population needs a new
   *   array. This declaration owns no memo or independent validity mechanism.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   The bridge retains registration arrays and settles retry timers; its
   *   observer owns transferred input conditions. This member acquires no handle.
   */
  register(
    record: string,
    inputs: readonly TtscWatchInput[],
    failed?: boolean,
    startedAt?: number,
    privateStorage?: boolean,
    requiredSignal?: boolean,
    delivery?: {
      affected?: TtscProjectRegistration["affected"];
      digest?: string;
      file: string;
      signal: string;
    },
  ): string | undefined;
}
