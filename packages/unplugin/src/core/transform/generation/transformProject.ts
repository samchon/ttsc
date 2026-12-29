import path from "node:path";
import { SharedE2ETrace } from "ttsc/internal/e2e-trace";

import type { ResolvedTtscUnpluginOptions } from "../../options/ResolvedTtscUnpluginOptions";
import { GenerationAuthority } from "../cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { disposeCachedTransform } from "../cache/disposeCachedTransform";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { TRANSFORM_ADOPTED_RESULTS } from "../session/TRANSFORM_ADOPTED_RESULTS";
import { TRANSFORM_FAILED_GENERATION_VALIDATIONS } from "./TRANSFORM_FAILED_GENERATION_VALIDATIONS";
import { TRANSFORM_GENERATION_FAILURES } from "./TRANSFORM_GENERATION_FAILURES";
import type { TtscCompilerMembershipHint } from "./TtscCompilerMembershipHint";
import type { TtscGenerationProofFailures } from "./TtscGenerationProofFailures";
import { captureTransformGeneration } from "./captureTransformGeneration";
import { carryTransformAttemptInputs } from "./carryTransformAttemptInputs";
import { createUnstableGenerationError } from "./createUnstableGenerationError";
import { selectTransformAttemptDisposition } from "./selectTransformAttemptDisposition";

/**
 * Compile one whole project generation, retrying within a bound while its proof
 * is lost to a filesystem race.
 *
 * A capture whose snapshot could not be proven stable is disposed and attempted
 * again. At the movement or absolute attempt cap, a coherent diagnostic verdict
 * is returned; otherwise a terminal `TtscUnstableGenerationError` carries the
 * failed environment, so later deliveries replay the verdict until that
 * environment provably changes instead of each repeating a whole-project
 * compile.
 *
 * The bound is for a project that keeps moving, so it counts the failures that
 * say the project moved: every compile here that fails its proof, and every
 * adoption whose own window moved. An attempt that adopted another worker's
 * compile and could not prove it failed for one of two reasons
 * (`TtscAdoptionVerdict`, samchon/ttsc#1479). When the publication itself
 * failed its proof on this disk, the attempt says nothing about the project
 * moving: the attempt after it refuses that publication and compiles the same
 * state here, or claims the state the project moved to, and it does not spend
 * the bound, which a pool would otherwise exhaust on publications while its
 * project moved once, and end the delivery in an unstable verdict that
 * compiling the state resolves. When the publication held and only this
 * worker's window moved around it, the attempt is a moved window like any
 * compile's here, and spends the bound; its retry claims whatever state it then
 * reads, and adopts the same publication again when the project's content never
 * changed. Refusing it, as every failed adoption once was, compiled on a
 * Turbopack pool a state the pool had already compiled and proven, for an event
 * that changed nothing. The attempts are capped at twice the bound all the
 * same, so a project that keeps moving from one published state to the next
 * ends too.
 *
 * A failed compile (a `failure` or `exception` envelope) needs no proven
 * snapshot, since its verdict is its diagnostics, but it does need the project
 * to have held still across it. One that read a source repaired while it ran
 * reports a state already gone, and a host that takes its dependencies when the
 * transform returns, as Turbopack does, records the repair as the baseline and
 * never re-runs the module. It is compiled again, and when the project moves
 * under the retry too, the retry's own failure is returned. A publication
 * refuted here cannot supply that failure, even on the last attempt (#3476).
 *
 * If the session ends while a capture is finishing, dispose its result here and
 * stop before another attempt can dispatch with the old lease (#3462).
 *
 * A plugin-reported dependency path is certified only against a witness read
 * before the compile (samchon/ttsc#1541), and a compile learns such paths only
 * from its own envelope. An attempt whose one failure is a dependency path it
 * reported for the first time is retried with that path witnessed. It says
 * nothing about the project moving, so it does not spend the bound, and the cap
 * of twice the bound still ends a project whose dependencies never settle. The
 * compiler's case policy is learned the same way: a walk primed with another
 * policy is taken again under the one the compile reported
 * (samchon/ttsc#1545).
 *
 * A local success whose only lost premise is explicitly unavailable host
 * observation may qualify for local delivery. TtscGenerationProof additionally
 * requires an explicitly nonwatching host and actual cache withdrawal for every
 * delivery. It alone can share recorded first-module baselines inside the same
 * explicit pass. This incomplete result cannot authorize ordinary resident
 * reuse, a persistent project record or shared publication; repeated modules
 * and later passes recapture. Actual changes, conflicts and unexplained missing
 * proof retain the stabilization gate.
 *
 * Enabled private tracing records each computed disposition before its state is
 * applied. It does not supply proof when capture throws or tracing fails.
 *
 * @evidence contracts/common.md#principled-implementation Each capture establishes config coherence and reusable success proof or a current diagnostic verdict; a local stable success with only explicit unavailable host observations instead transfers an incomplete local result whose bounded first deliveries require the common nonwatching pass owner, while mixed mutation, missing or conflicting proof retains retry admission.
 * @evidence contracts/common.md#clear-and-simple-design The pure attempt policy selects acceptance and retry budgets; this loop owns mutable learned facts and resource handoff, capture owns proof construction, and the shared error builder owns terminal rendering and final disposal.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Retrying follows learned dependencies/case policy or refuted publication payload rather than an endless workaround chain; only lossless producer-authorized observation unavailability can permit a local fresh answer, and it never becomes complete or persistent/shared success proof or excuses actual mutation.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain movement versus absolute budgets, failed-compile diagnostics and learned facts; separated props state delivery, tracking and inherited witness meaning.
 * @evidence contracts/portability.md#os-neutral-implementation Each capture delegates native filesystem and compiler behavior to injected host boundaries; reported compiler case policy is carried between attempts rather than guessed from OS names.
 * @evidence contracts/performance.md#efficient-algorithms At most four captures bound retry count, not each capture's project/config/input bytes, native walks, compiler/plugin work, observer setup or session waiting time. Each rejected attempt copies the cumulative witnessed Set and scans its external dependencies into that copy; the next capture receives a separate array of its names; supplied spellings contribute hashing/text cost. Terminal rendering visits retained attempts/witnesses, and disposal delegates observer/probe cleanup rather than making those effects constant work. Enabled tracing serializes disposition scalars and path text through the existing bounded append sink; disabled tracing skips that payload construction.
 * @evidence contracts/performance.md#reuse-equivalent-work Learned dependency names and reported compiler case policy carry into the next capture, which takes new observations; previous witness bytes are not reused as fresh proof. The exact refuted publication payload is excluded on the next lookup; another payload under that same projected state still requires separate proof. This loop shares no cache entry itself; its caller owns generation/terminal Promise sharing and current-environment replay admission.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each nonterminal rejected capture is detached through the shared disposer before retry; terminal error construction does the same for the final failed capture, while diagnostic/success/fresh-only return transfers the generation to its caller. Cleanup failures do not certify native release. Up to four attempt aggregates remain, but their path/detail bytes and cumulative witnessed dependency names have no byte cap; the terminal error retains comparison data under cache-owner lifetime. Capture owns its own acquisition-failure cleanup and escaped errors.
 */
export async function transformProject(props: {
  /** Adapter aliases re-stated over inherited project paths for compilation. */
  aliasPaths: Record<string, string[]>;

  /** Compiler-option overlay, preserving the underlying config semantics. */
  compilerOptions: Record<string, unknown>;

  /** Detached environment selected before this generation's cache lookup. */
  compilerEnvironment?: NodeJS.ProcessEnv;
  /** Explicit override retained with persisted invocation proof. */
  runExternalCode?: boolean;

  /** Previous native root policy; the new compiler report can refute it. */
  compilerMembership?: TtscCompilerMembershipHint;

  /** Native path of the module whose delivery initiated this capture. */
  currentFile: string;

  /** Delivered module text compared against the compiler's disk observation. */
  currentSource: string;

  /** False for preparation, whose source read is not a host module delivery. */
  reportDivergence?: boolean;

  /** Receives the report of a host rewrite; stderr when omitted. */
  notice?: (text: string) => void;

  /**
   * Delivery pass this compile was started for; see
   * {@link TtscCachedProjectTransform.deliveryEpoch}.
   */
  deliveryEpoch?: number;

  /** Host filesystem boundary for project and external-input proof. */
  filesystem: TtscTransformFilesystemOperations;

  /** Native plugin descriptors supplied to the compiler. */
  plugins?: ResolvedTtscUnpluginOptions["plugins"];

  /**
   * Explicit common source root; omitted direct callers use the config
   * directory.
   */
  projectRoot?: string;

  /** Whether live membership observers may transfer to a retained generation. */
  retainProjectMembership: boolean;

  /**
   * Whether the generation may keep watchers whose silence stands in for
   * re-reading its inputs. False once the host or the environment declares
   * polling (samchon/ttsc#1395); the generation then validates every delivery
   * against its recorded state.
   */
  retainNotifications: boolean;

  /**
   * The shared compile store, when the cache shares its compiles
   * (samchon/ttsc#1390, samchon/ttsc#2666).
   */
  session?: string;

  /** A reset withdraws pending deliveries and prevents further attempts. */
  sessionEnd?: AbortSignal;

  /** Whether the compile is answered before its publication is written. */
  publishInBackground?: boolean;

  /** Whether a pre-compile membership tracker should witness the capture window. */
  trackProjectMembership: boolean;

  /** Native project config selected for the whole-project transform. */
  tsconfig: string;

  /**
   * Dependency-only paths the last generation of this cache key reported
   * (`TRANSFORM_CACHE_DEPENDENCY_WITNESSES`), to be witnessed before the
   * compile; see {@link TtscCachedProjectTransform.externalDependencyInputs}.
   */
  witnessedDependencies?: readonly string[];

  /**
   * The case policy the last generation of this cache key reported
   * (`TRANSFORM_CACHE_CASE_POLICIES`, samchon/ttsc#1545).
   */
  useCaseSensitiveFileNames?: boolean;

  /**
   * The project's last accepted generation; only the first attempt certifies
   * the changes since it.
   */
  predecessor?: TtscCachedProjectTransform;

  /** The owner that leases the resident host, for a session that goes on. */
  lease?: object;
}): Promise<TtscCachedProjectTransform> {
  const attemptTrace = SharedE2ETrace.open();
  const attempts: TtscGenerationProofFailures[] = [];
  let rejected: string | undefined;
  let moved = 0;
  let witnessed = new Set(props.witnessedDependencies);
  let useCaseSensitiveFileNames = props.useCaseSensitiveFileNames;
  let compilerMembership = props.compilerMembership;
  for (let attempt = 0; ; attempt += 1) {
    props.sessionEnd?.throwIfAborted();
    const cached = await captureTransformGeneration({
      ...props,
      predecessor:
        props.predecessor === undefined
          ? undefined
          : { cached: props.predecessor, certify: attempt === 0 },
      compilerMembership,
      rejected,
      useCaseSensitiveFileNames,
      witnessedDependencies: [...witnessed],
    });
    // Reset already withdrew this promise and owns disposal of its answer.
    // Finish the dispatched capture without retrying in a new session (#3462).
    if (props.sessionEnd?.aborted) return cached;
    const disposition = selectTransformAttemptDisposition({
      resultType: cached.result.type,
      configStateComplete: cached.configStateComplete,
      snapshotDeliveryOnly: GenerationAuthority.isSnapshotOnly(cached),
      projectSnapshotComplete: GenerationAuthority.isReusable(cached),
      projectHeldStill: cached.projectHeldStill,
      observationsComplete:
        cached.result.type === "failure"
          ? cached.result.observationsComplete
          : undefined,
      hostInputProofFailureCount:
        cached.result.type === "failure"
          ? Object.keys(cached.result.hostInputProofFailures ?? {}).length
          : 0,
      failures: TRANSFORM_GENERATION_FAILURES.get(cached.result),
      adopted: TRANSFORM_ADOPTED_RESULTS.get(cached.result),
      attempt,
      moved,
      rejected,
    });
    attemptTrace?.("bridge-attempt-disposition", {
      pid: process.pid,
      cwd: cached.projectRoot,
      data: {
        tsconfig: props.tsconfig,
        currentFile: props.currentFile,
        temporaryTsconfig: cached.temporaryTsconfig,
        scratchDirectory: cached.scratchDirectory,
        attempt,
        movedBefore: moved,
        rejectedBefore: rejected ?? null,
        kind: disposition.kind,
        freshDeliveryOnly: disposition.freshDeliveryOnly,
        movedAfter: "moved" in disposition ? disposition.moved : null,
        rejectedAfter:
          "rejected" in disposition ? (disposition.rejected ?? null) : null,
      },
    });
    if (disposition.kind === "fresh-only") {
      // Missing observations never authorize persistent or shared reuse. A
      // coherent fresh-only local success may separately earn bounded first
      // deliveries through the common nonwatching pass owner (#1713).
      cached.authority = GenerationAuthority.FRESH_PASS;
    } else if (disposition.freshDeliveryOnly) {
      cached.authority = GenerationAuthority.FRESH_SINGLE;
    }
    if (disposition.kind === "accepted" || disposition.kind === "fresh-only") {
      return cached;
    }
    attempts.push(disposition.failures);
    const nextInputs = carryTransformAttemptInputs(
      witnessed,
      useCaseSensitiveFileNames,
      cached,
    );
    witnessed = nextInputs.witnessed;
    useCaseSensitiveFileNames = nextInputs.useCaseSensitiveFileNames;
    compilerMembership = cached.compilerMembership;
    // A publication refuted here would be found again by a retry for the same
    // state, which therefore compiles and replaces it. A retry whose project
    // moved to another state claims that state's publication, and adopts it:
    // refusing it too, measured on a Turbopack pool, compiled a state another
    // worker had just published, while the next edit was already landing. An
    // adoption whose own window moved refutes nothing, and is counted as the
    // compile it stood in for.
    rejected = disposition.rejected;
    moved = disposition.moved;
    // A failed compile the project moved under twice still names its own
    // diagnostics, which say more than an unstable-generation error. They are
    // about a state that is gone, so the host watches from that one.
    if (disposition.kind === "diagnostic") {
      cached.overtaken = TRANSFORM_FAILED_GENERATION_VALIDATIONS.get(
        cached.result,
      )?.overtaken;
      return cached;
    }
    if (disposition.kind === "terminal") {
      // No complete snapshot ends here, and every other capture records its
      // validation.
      throw createUnstableGenerationError(
        props.projectRoot ?? path.dirname(props.tsconfig),
        attempts,
        TRANSFORM_FAILED_GENERATION_VALIDATIONS.get(cached.result)!,
      );
    }
    disposeCachedTransform(cached);
  }
}
