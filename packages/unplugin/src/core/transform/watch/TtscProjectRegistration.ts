import { MANAGED_PROJECT_RECORDS } from "../../bridge/MANAGED_PROJECT_RECORDS";
import type { TtscWatchInput } from "./TtscWatchInput";

/**
 * What one delivery hands a host that observes the project through its record
 * (`TtscTransformHooks.project`): the record file and the inputs a watching
 * session's bridge observes to move it. A digest identifies snapshot bytes
 * accepted by persistence, which can find identical bytes without rewriting. An
 * existing record handed over without acceptance for that revision has no
 * digest.
 *
 * @evidence contracts/common.md#principled-implementation The record path, optional accepted snapshot digest, failure flag and snapshot callback distinguish revision-specific byte acceptance from a record merely found after persistence refusal.
 * @evidence contracts/common.md#clear-and-simple-design One delivery carrier groups the persisted record with its live-watch inputs while keeping reading behind a named callback signature.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent digest remains absent when persistence accepted no snapshot for this revision; identical existing bytes can be accepted without rewriting, and an arbitrary older record gains no guessed current proof.
 * @evidence contracts/common.md#meaningful-documentation Native members explain digest ownership, recovery state and snapshot replacement; separated members and tags follow documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation The actual native record spelling is carried separately from its content digest and input identities, with no OS-wide case assumption.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscProjectRegistration only declares a shape; it has no computation at
 *   runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscProjectRegistration only declares a shape; it has no work to reuse at
 *   runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscProjectRegistration only declares a shape; it has no handle or
 *   retained state at runtime.
 */
export interface TtscProjectRegistration {
  /** The adapter selected a generated managed record. */
  [MANAGED_PROJECT_RECORDS]?: true;

  /**
   * Whether one of the `changed` inputs, in the spelling of {@link inputs}, can
   * change what `file` compiles to. A successful generation supplies it, so a
   * bridge can run the modules a change reaches instead of all of them. A host
   * can change the contents of its set between calls (#3519).
   *
   * @evidence contracts/common.md#principled-implementation The generation that produced the outputs answers from its own import graph and declared dependencies.
   * @evidence contracts/common.md#clear-and-simple-design The public predicate accepts any host's current set. The bridge owns sharing across modules in one batch.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A generation that cannot answer supplies none, and its host runs every module.
   * @evidence contracts/common.md#meaningful-documentation The comment states the question, the spelling and who supplies the answer.
   * @evidence contracts/portability.md#os-neutral-implementation Inputs keep their registered native spelling, and files compare by the generation's filesystem identity.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration delegates routing and dependency selection to the generation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The host owns its change set. Only the bridge and restoration supply immutable batches.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains nothing; the bridge owns how long it keeps one.
   */
  affected?: (file: string, changed: ReadonlySet<string>) => boolean;

  /**
   * The digest of snapshot bytes this process wrote or found identical in
   * {@link record} for the delivery's revision (`projectRecordDigest`), or
   * `undefined` when persistence accepted no bytes for that revision. A host
   * that keeps no snapshot of the record compares it with the record's bytes
   * before it serves the module from a cache
   * (`createRollupCachedModuleProof`).
   */
  digest?: string;

  /** Whether the delivery failed and the inputs are the recovery inputs. */
  failed: boolean;

  /**
   * This registration's retained snapshot of generation and routing inputs,
   * with the evidence the record holds, for a bridge that observes them live.
   * Additional config-selection inputs produce a new immutable snapshot, so
   * later registrations can replace the bridge's observed input set.
   */
  inputs: TtscWatchProjectInputs;

  /** Host-approved record path; digest identifies the accepted snapshot bytes. */
  record: string;
}

/**
 * Obtain the readonly watching snapshot retained for this registration.
 *
 * Later registrations may carry a new snapshot when the same generation gains
 * another selection dependency. Consumers must not mutate the array or
 * entries.
 *
 * @evidence contracts/common.md#principled-implementation The zero-argument result exposes a registration's stable snapshot while later registrations can represent an expanded dependency set.
 * @evidence contracts/common.md#clear-and-simple-design A named function alias preserves the existing property signature and avoids changing callback assignability through method syntax.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Snapshot delivery carries recorded inputs instead of reconstructing evidence from an expected cache outcome.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe snapshot replacement and caller ownership; separated tags follow documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation Native spellings and identity facts stay in the input carrier; this callback performs no platform-dependent path rewrite.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscWatchProjectInputs only declares a shape; it has no computation at
 *   runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscWatchProjectInputs only declares a shape; it has no work to reuse at
 *   runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscWatchProjectInputs only declares a shape; it has no handle or
 *   retained state at runtime.
 */
export type TtscWatchProjectInputs = () => readonly TtscWatchInput[];
