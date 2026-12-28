import type { TtscCompilerArgumentsWitness } from "../transform/tsconfig/TtscCompilerArgumentsWitness";
import type { TtscWatchInputEvidence } from "../transform/watch/TtscWatchInputEvidence";
import type { ITtscProjectMembershipPolicy } from "../tsconfig/ITtscProjectMembershipPolicy";

/**
 * What a project record file holds (`projectRecordFile`): the state of the
 * project the generation that wrote it was compiled from, as the evidence of
 * the evidenced inputs handed to the adapter and the digest of the root files
 * the adapter's walk admitted.
 *
 * The file is the project's state as one file. A generation is a compile of the
 * whole project, so every module's output is a function of that state and
 * nothing finer; a host therefore records this one file, beside the module
 * itself, and its own snapshot or watcher decides when the module runs again.
 * Byte changes communicate deliveries and signal attempts: a delivery writes
 * the record of its generation (`writeProjectRecordFile`), a watching session's
 * bridge bumps `signal` when an observer reports a change to a recorded input
 * (`signalProjectRecordFile`), and a build start proves each recorded input
 * against the disk and attempts to move a record whose state has moved while
 * nothing ran or that it cannot read, and removes one whose tsconfig is gone
 * (`refreshProjectRecordFiles`).
 *
 * @evidence contracts/common.md#principled-implementation
 *   The optional captured invocation, input evidence and separate membership policy express the generation's
 *   file/predicate and root-population dependencies; signal changes record bytes
 *   without claiming that an observer already owns a new generation.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One persisted project record is the host's dependency boundary rather than
 *   exposing every compiler input through incompatible host watcher APIs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Signals encode actual observed changes; the record contains no fabricated
 *   compiler output or consumer-specific expected state.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs and spaced members explain persistence, membership-null
 *   meaning and signal purpose under the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Absolute native input keys, root and tsconfig spellings retain their
 *   producer anchors; recorded evidence/policy supplies case and identity
 *   distinctions for replay. The signal is protocol state, not a timestamp or
 *   proof that a native watcher received the movement.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   Serialization, membership hashing and native replay are algorithms of the
 *   record writer/proof consumers; this representation selects none itself.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Carries recorded evidence and membership facts, but fresh replay and native
 *   lifetime authority remain with consumers; shape equality alone permits no reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Record persistence and cached input/evidence populations are owned by
 *   writer, refresh and bridge consumers. This data shape acquires no handle
 *   and independently imposes no population or byte bound.
 */
export interface TtscProjectRecord {
  /** Whether the adapter selected this record from generated private storage. */
  privateStorage?: true;

  /** Captured invocation; older records without it require a fresh delivery. */
  compilerArguments?: TtscCompilerArgumentsWitness;
  /**
   * The paths the generation's plugins reported as dependencies outside the
   * project walk (`TtscCachedProjectTransform.externalDependencyInputs`),
   * absent when there were none. A later process witnesses them before its
   * first compile, which otherwise learns them only from its own envelope and
   * compiles again (samchon/ttsc#1743). They only say what to read.
   */
  dependencies?: readonly string[];

  /**
   * The environment variables the generation's plugins read through `ctx.Env`
   * (the envelope's `environmentInputs`), each with a digest of the value read;
   * absent when they read none. The value itself can be a token, so it stays
   * out of the file (`EnvironmentInputDigests`, samchon/ttsc#3916). A later
   * process proves each against its own compiler environment before the record
   * may stand for the output.
   */
  environmentInputs?: Readonly<Record<string, string>>;

  /**
   * The files whose global declarations every module could use, as the
   * generation's graph listed them; absent when it gave no list. A module names
   * no import for a global, so once such a file declares none, only this list
   * still says that it reached the module (`restoredModules`).
   */
  globals?: readonly string[];

  /**
   * Evidenced delivery inputs, keyed by absolute path, with the state the
   * generation recorded for them. An input whose generation recorded no state,
   * a failed compile's recovery input among them, carries the state the adapter
   * read when it wrote the record.
   */
  inputs: Record<string, TtscWatchInputEvidence>;

  /**
   * The root files the adapter's walk admitted, as `membershipRecordDigest`
   * digests them under the policy stored beside it, so a refresh walks the same
   * rule, with every directory the walk entered, as the membership input a
   * delivery hands a watching observer carries it (`projectMembershipInput`);
   * `null` for a generation that had no walk.
   */
  membership: {
    digest: string;
    directories: readonly string[];
    policy: ITtscProjectMembershipPolicy;
  } | null;

  /** Source observation taken before the failed compiler invocation. */
  recoveryTree?: { file: string; digest: string | null };

  /**
   * The {@link inputs} that only routed a module to the project. The compiler
   * never read them, so a later generation names them only once it delivers a
   * module they route. Its record keeps the ones that still hold.
   */
  routed?: readonly string[];

  /** A restoring host must request delivery under a newly resolved workspace. */
  workspaceReplayRequired?: true;

  /** The project root the walk starts from and every input lies below or beside. */
  root: string;

  /**
   * The signal sequence since the record was last written from a generation.
   * Repeated retry movements can increment it for the same unsettled change; it
   * is not a count of distinct edits or proof of host receipt. It changes the
   * bytes for a host that compares them.
   */
  signal: number;

  /**
   * Every module of the project was told to run since this state was written,
   * and none has been delivered from it since. Whoever writes the next state
   * need not tell them again (`restoredModules`). The project's signal sets it
   * (`signalProjectRecordFile`), and a delivery writes the record without it.
   */
  told?: true;

  /** The tsconfig the record belongs to, as the adapter names it. */
  tsconfig: string;
}
