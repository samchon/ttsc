import type { ITtscCompilerDiagnostic } from "../ITtscCompilerDiagnostic";
import type { ITtscCompilerTransformation } from "../ITtscCompilerTransformation";

/**
 * Internal result captured from TypeScript-Go or native plugin sidecars.
 *
 * @evidence contracts/common.md#principled-implementation Exit status, actual normal completion, diagnostics, streams, check-generation witnesses and optional emitted-source provenance remain separate. Absent provenance, an unknown output's empty source list and a complete empty output map differ; null input witnesses record absence while missing keys establish no reusable proof.
 * @evidence contracts/common.md#clear-and-simple-design One result record carries process facts and separately requested emitted-file/provenance data without making display-text parsing responsible for source ownership.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Streams derive from actual host output, though failure normalization can move stdout into stderr and phase composition can concatenate them. Numeric status remains separate from normal-completion proof; neither diagnostic text nor normalization invents successful execution or source ownership.
 * @evidence contracts/common.md#meaningful-documentation Native comments state status versus actual completion, emitted-list availability, generation ownership, null versus missing witnesses and unknown/ambiguous provenance states; member and tag separation follow the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Provenance distinguishes actual absolute native output spelling from physical source identity captured by the producer or stable external observations; neither path is case-folded or reconstructed from a URL, and each producer owns its resolution premise.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface TtscBuildResult {
  /** Compiler-time graph of the same check generation, when transported. */
  graph?: ITtscCompilerTransformation.IReferenceGraph;
  /** Structured compiler/plugin diagnostics, supplied or parsed from output. */
  diagnostics: ITtscCompilerDiagnostic[];

  /** This transform invocation acknowledged its complete Program report. */
  typeScriptDiagnosticsReported?: true;

  /** Compiler-reported output coordinates, relocated for cached runtime runs. */
  emittedFiles?: string[];

  /** This admitted runtime generation owns a private output bundle, not files. */
  bundledOutputs?: true;

  /**
   * Emitter provenance for written JavaScript and JSON project markers. Keys
   * are absolute native outputs; values carry contributing physical sources.
   * Native producers capture those identities in the compile generation. The
   * external compiler adapter instead requires matching pre/post source
   * selection, effective options, physical identities and contents, including
   * the selected executable. It cannot detect a concurrent change restored
   * between observations.
   *
   * Multiple sources are ambiguous for single-file routing, and an empty list
   * means the producer could not establish full ownership under its premise.
   *
   * Absent means unavailable or an older producer. A present empty map means a
   * supported producer reported no writes eligible for source tracking.
   * Consumers must not infer source ownership from emitted filenames in either
   * unknown state. Provenance does not by itself establish overall build
   * success.
   */
  emittedSources?: Record<string, readonly string[]>;

  /**
   * Actual proof-refusal reasons for reported output paths. Diagnostic context
   * alone establishes no source ownership and does not replace compiler
   * errors.
   */
  emittedSourceProofFailures?: Readonly<Record<string, string>>;

  /**
   * Inputs captured by descriptor evaluation or contributing native
   * generations.
   */
  hostInputs?: string[];

  /**
   * Generation-captured SHA-256 witnesses, keyed by declared native input. Null
   * records observed absence; a missing key supplies no reusable proof.
   */
  hostInputHashes?: Record<string, string | null>;

  /**
   * Generation-captured physical paths, or null for observed absence. Missing
   * keys preserve unavailable or conflicting proof without a later realpath.
   */
  hostInputRealpaths?: Record<string, string | null>;

  /**
   * Environment variables native plugins read through `ctx.Env` in a
   * contributing generation, with the value read or null when unset. A
   * completed result stays valid only while each still has that value.
   */
  environmentInputs?: Record<string, string | null>;

  /**
   * Every filesystem predicate the compiler's answer depended on, keyed by
   * absolute native path: the native host's own record of what it asked, or,
   * for a project the installed tsc compiles, what that tsc's file list and
   * resolution trace reported just before the build. Present only when that
   * record is complete: a later process that finds each predicate still
   * answering as recorded would compile the same Program, so the result is
   * provable without asking the compiler again.
   */
  compilerObservations?: Record<
    string,
    ITtscCompilerTransformation.IInputObservation
  >;

  /**
   * For a `package.json` among {@link compilerObservations}, the hash of only
   * the members the compiler reads (`packageManifestProjection`), recorded from
   * the same bytes as its whole-text hash. A manifest whose whole text changed
   * still answers as recorded while this hash holds. Absent for a manifest only
   * its whole text can stand for, including one the Program imports as a JSON
   * module.
   */
  manifestProjections?: Record<string, string>;

  /** A contributing producer explicitly reported incomplete observations. */
  observationsComplete?: false;

  /**
   * Every file of the selected project's Program, by absolute native path, as
   * the producer that loaded that Program reported it in the same run: the
   * upstream compiler's `--listFiles` answer or a resident host's own Program.
   * A watch cycle hands it to its topology instead of asking the compiler a
   * second time (#1865). An empty array from a watch session withdraws the
   * prior list (#3522). Absence leaves that list available for later reuse.
   * Neither supplies membership for this cycle.
   */
  programFiles?: readonly string[];

  /** Physical sibling project configs delegated by a workspace-aware check. */
  workspaceConfigs?: readonly string[];

  /** Default config of the invoking workspace package, including alternate runs. */
  workspaceOwner?: string;

  /**
   * Each absolute path workspace ownership consulted, mapped to what it found:
   * `sha256:<hex>` of the bytes read, the `file`, `directory` or `other` kind
   * of a stat, `missing`, `unavailable`, or `realpath:` and the resolved path.
   * A watch observes these paths, since their changes can move a delegation
   * without touching the Program.
   */
  workspaceInputs?: Readonly<Record<string, string>>;

  /**
   * Actual spawn completion fact before null-status coercion. True requires a
   * present native exit status and no terminating signal; absence proves no
   * completion premise for generation-owned metadata.
   */
  processCompletedNormally?: boolean;

  /** A check rejected the project before emit. A root emit cannot repair it. */
  checkFailed?: true;

  /**
   * The project's plugins could not be loaded, so nothing was compiled. Another
   * build under the same config loads the same plugins and fails the same way.
   */
  pluginSetupFailed?: true;

  /**
   * Files semantically checked by this build when reported by an incremental
   * producer.
   */
  checkedFiles?: number;

  /**
   * Files walked by file-level lint rules when reported by an incremental check
   * host.
   */
  lintedFiles?: number;

  /** Process-style exit status. `0` means success. */
  status: number;

  /** Host stdout text after any failure normalization or phase composition. */
  stdout: string;

  /** Host stderr text after any failure normalization or phase composition. */
  stderr: string;
}
