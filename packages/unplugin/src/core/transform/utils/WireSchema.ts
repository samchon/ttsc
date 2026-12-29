import path from "node:path";
import { EnvironmentInputDigests } from "ttsc/internal/compiler-input";

import { normalizeGraphInputObservation } from "../envelope/normalizeGraphInputObservation";

/**
 * Single typed wire-decoding and schema-guard owner for persisted compiler
 * answers, project records, and Metro evidence/fact packs.
 *
 * Centralizes record, SHA-256 digest, path-map, source-map, diagnostic,
 * membership, observation, graph, and stored-result guards so every disk and
 * cross-worker reader validates untrusted JSON once against one contract.
 *
 * @evidence contracts/common.md#principled-implementation Strict runtime type guards reject null, arrays masquerading as dictionaries, non-hex digests, empty keys, and malformed nested compiler fields fail-closed.
 * @evidence contracts/common.md#clear-and-simple-design One shared namespace replaces duplicated JSON/digest/compiler-envelope predicates across shared-compile publications, graph indexes, project records, and Metro stores.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown or malformed shapes return false rather than coercing or fabricating defaults.
 * @evidence contracts/common.md#meaningful-documentation Each guard documents the wire boundary it checks.
 * @evidence contracts/portability.md#os-neutral-implementation Absolute-path checks use Node path semantics; digests and reason codes are ASCII hex/slug patterns independent of platform.
 * @evidence contracts/performance.md#efficient-algorithms Direct own-key iteration rejects malformed maps on the first invalid member without materializing intermediate Object.values arrays.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless predicates over caller-owned decoded JSON values.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state or handles.
 */
export namespace WireSchema {
  /** A checked stored compiler result whose environment reads are digests. */
  export type StoredCompilerResult = Record<string, unknown> & {
    environmentInputs?: Readonly<Record<string, string>>;
  };

  /** Plain JSON dictionary, excluding arrays and `null`. */
  export function isPlainRecord(
    value: unknown,
  ): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  /** Lowercase 64-character SHA-256 hex digest. */
  export function isSha256Digest(value: unknown): value is string {
    return typeof value === "string" && SHA256_RE.test(value);
  }

  /** Non-empty string (path name or opaque witness). */
  export function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length !== 0;
  }

  /** Complete array of strings. */
  export function isStringList(value: unknown): value is string[] {
    return (
      Array.isArray(value) && value.every((entry) => typeof entry === "string")
    );
  }

  /** Array of non-empty strings (may be empty). */
  export function isNonEmptyStringList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(isNonEmptyString);
  }

  /** Producer physical identity: explicit `null` absence or absolute path. */
  export function isPhysicalIdentity(value: unknown): value is string | null {
    return (
      value === null || (isNonEmptyString(value) && path.isAbsolute(value))
    );
  }

  /** Content witness: explicit `null` unavailable marker or SHA-256 digest. */
  export function isContentWitness(value: unknown): value is string | null {
    return value === null || isSha256Digest(value);
  }

  /** Compact lowercase slug describing a proof failure reason. */
  export function isProofFailureReason(value: unknown): value is string {
    return typeof value === "string" && PROOF_FAILURE_REASON_RE.test(value);
  }

  /** Dictionary keyed by non-empty (and optionally absolute) path strings. */
  export function isPathMap(
    value: unknown,
    accepts: (entry: unknown) => boolean,
    absolute = false,
  ): boolean {
    if (!isPlainRecord(value)) return false;
    for (const file in value) {
      if (
        Object.hasOwn(value, file) &&
        (file.length === 0 ||
          (absolute && !path.isAbsolute(file)) ||
          !accepts(value[file]))
      ) {
        return false;
      }
    }
    return true;
  }

  /** Copy only listed own fields, preserving absence of optional sections. */
  export function pickFields(
    value: Record<string, unknown>,
    names: readonly string[],
  ): Record<string, unknown> {
    const fields: Record<string, unknown> = {};
    for (const name of names) {
      if (Object.hasOwn(value, name)) fields[name] = value[name];
    }
    return fields;
  }

  /** Compiler membership extension and output-directory policy. */
  export function isCompilerMembership(value: unknown): boolean {
    return (
      isPlainRecord(value) &&
      Array.isArray(value.inputExtensions) &&
      value.inputExtensions.length !== 0 &&
      value.inputExtensions.every(
        (extension) =>
          typeof extension === "string" &&
          extension.length > 1 &&
          extension.startsWith(".") &&
          !extension.includes("/") &&
          !extension.includes("\\"),
      ) &&
      isPhysicalIdentity(value.outDir) &&
      isPhysicalIdentity(value.declarationDir)
    );
  }

  /** Compiler input observation including optional listing filters. */
  export function isCompilerObservation(value: unknown): boolean {
    return (
      isPlainRecord(value) &&
      (value.rootExtensions === undefined ||
        isNonEmptyStringList(value.rootExtensions)) &&
      (value.sourceRoot === undefined ||
        typeof value.sourceRoot === "string") &&
      normalizeGraphInputObservation(value) !== undefined
    );
  }

  /** Compiler reference graph with all consumed wire sections checked. */
  export function isCompilerGraph(graph: unknown): boolean {
    return (
      isPlainRecord(graph) &&
      isPathMap(graph.edges, isNonEmptyStringList) &&
      isNonEmptyStringList(graph.globals) &&
      isNonEmptyStringList(graph.configs) &&
      (graph.compilationSnapshot === undefined ||
        isNonEmptyString(graph.compilationSnapshot)) &&
      (graph.useCaseSensitiveFileNames === undefined ||
        typeof graph.useCaseSensitiveFileNames === "boolean") &&
      (graph.membership === undefined ||
        isCompilerMembership(graph.membership)) &&
      (graph.candidates === undefined ||
        isPathMap(graph.candidates, isNonEmptyStringList)) &&
      (graph.resolutionInputs === undefined ||
        isNonEmptyStringList(graph.resolutionInputs)) &&
      (graph.contentMapperInputs === undefined ||
        isNonEmptyStringList(graph.contentMapperInputs)) &&
      (graph.inputHashes === undefined ||
        isPathMap(graph.inputHashes, isContentWitness)) &&
      (graph.inputRealpaths === undefined ||
        isPathMap(graph.inputRealpaths, isPhysicalIdentity)) &&
      (graph.inputProofFailures === undefined ||
        isPathMap(graph.inputProofFailures, isProofFailureReason)) &&
      (graph.inputObservations === undefined ||
        isPathMap(graph.inputObservations, isCompilerObservation))
    );
  }

  /** Single compiler diagnostic record. */
  export function isCompilerDiagnostic(value: unknown): boolean {
    return (
      isPlainRecord(value) &&
      typeof value.messageText === "string" &&
      (value.file === null || typeof value.file === "string") &&
      (typeof value.code === "string" || Number.isSafeInteger(value.code)) &&
      (value.category === "error" ||
        value.category === "warning" ||
        value.category === "suggestion" ||
        value.category === "message") &&
      (value.start === undefined || Number.isSafeInteger(value.start)) &&
      (value.length === undefined || Number.isSafeInteger(value.length)) &&
      (value.line === undefined || Number.isSafeInteger(value.line)) &&
      (value.character === undefined || Number.isSafeInteger(value.character))
    );
  }

  /** Source map v3 record supporting provenance projection. */
  export function isSourceMap(value: unknown): boolean {
    if (
      !isPlainRecord(value) ||
      value.version !== 3 ||
      typeof value.mappings !== "string" ||
      !isStringList(value.sources) ||
      !isStringList(value.names) ||
      (value.sourceRoot !== undefined && typeof value.sourceRoot !== "string")
    ) {
      return false;
    }
    return (
      value.sourcesContent === undefined ||
      (Array.isArray(value.sourcesContent) &&
        value.sourcesContent.every(
          (source) => source === null || typeof source === "string",
        ))
    );
  }

  /** Stored compiler transformation result in a shared publication manifest. */
  export function isStoredCompilerResult(
    value: unknown,
  ): value is StoredCompilerResult {
    if (
      !isPlainRecord(value) ||
      (value.type !== "success" && value.type !== "failure") ||
      !isPlainRecord(value.typescript) ||
      (value.environmentInputs !== undefined &&
        !EnvironmentInputDigests.is(value.environmentInputs)) ||
      (value.environmentReadsUndeclared !== undefined &&
        value.environmentReadsUndeclared !== true)
    ) {
      return false;
    }
    if (
      value.observationsComplete !== undefined ||
      value.workspaceReplayRequired !== undefined ||
      value.workspaceInputs !== undefined ||
      (value.hostInputProofFailures !== undefined &&
        (!isPlainRecord(value.hostInputProofFailures) ||
          Object.keys(value.hostInputProofFailures).length !== 0))
    ) {
      return false;
    }
    return (
      (value.diagnostics === undefined
        ? value.type === "success"
        : Array.isArray(value.diagnostics) &&
          value.diagnostics.every(isCompilerDiagnostic)) &&
      (value.dependencies === undefined ||
        isPathMap(value.dependencies, isNonEmptyStringList)) &&
      (value.dependenciesComplete === undefined ||
        isNonEmptyStringList(value.dependenciesComplete)) &&
      (value.volatile === undefined || isNonEmptyStringList(value.volatile)) &&
      (value.hostInputs === undefined ||
        isNonEmptyStringList(value.hostInputs)) &&
      (value.hostInputHashes === undefined ||
        isPathMap(value.hostInputHashes, isContentWitness, true)) &&
      (value.hostInputRealpaths === undefined ||
        isPathMap(value.hostInputRealpaths, isPhysicalIdentity, true)) &&
      (value.discoveryManifestProjections === undefined ||
        isPathMap(value.discoveryManifestProjections, isSha256Digest, true)) &&
      (value.pluginSources === undefined ||
        isPathMap(value.pluginSources, isNonEmptyString, true)) &&
      (value.graph === undefined || isCompilerGraph(value.graph))
    );
  }
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const PROOF_FAILURE_REASON_RE = /^[a-z0-9-]{1,64}$/;
