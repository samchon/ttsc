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
  /**
   * A checked stored compiler result whose environment reads are digests.
   *
   * @evidence contracts/common.md#principled-implementation Narrows a validated wire record so callers see optional digested `environmentInputs` without re-checking raw JSON.
   * @evidence contracts/common.md#clear-and-simple-design Type alias pairing validated record shape with digested environment inputs.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure type declaration without executable logic.
   * @evidence contracts/common.md#meaningful-documentation States that environment reads are stored as digests.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure type declaration.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Pure type declaration.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure type declaration.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure type declaration.
   */
  export type StoredCompilerResult = Record<string, unknown> & {
    environmentInputs?: Readonly<Record<string, string>>;
  };

  /**
   * Plain JSON dictionary, excluding arrays and `null`.
   *
   * @evidence contracts/common.md#principled-implementation Rejects primitives, `null`, and arrays so callers only inspect plain key-value objects.
   * @evidence contracts/common.md#clear-and-simple-design Single object-shape guard reused across all schema validators.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never coerces non-objects or accepts arrays as records.
   * @evidence contracts/common.md#meaningful-documentation States exact exclusion of arrays and null.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure JavaScript value check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time type and array check.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless type guard.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isPlainRecord(
    value: unknown,
  ): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  /**
   * Lowercase 64-character SHA-256 hex digest.
   *
   * @evidence contracts/common.md#principled-implementation Requires a string matching exactly 64 lowercase hexadecimal characters.
   * @evidence contracts/common.md#clear-and-simple-design Single compiled regex check shared across all digest fields.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects uppercase, truncated, or padded hex strings rather than normalizing untrusted wire inputs.
   * @evidence contracts/common.md#meaningful-documentation Specifies exact length and lowercase hex format.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure ASCII regex match.
   * @evidence contracts/performance.md#efficient-algorithms O(1) bounded 64-character regex test.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless type guard.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isSha256Digest(value: unknown): value is string {
    return typeof value === "string" && SHA256_RE.test(value);
  }

  /**
   * Non-empty string (path name or opaque witness).
   *
   * @evidence contracts/common.md#principled-implementation Rejects non-strings and empty strings.
   * @evidence contracts/common.md#clear-and-simple-design Minimal predicate reused by list and map validators.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never trims or accepts empty strings.
   * @evidence contracts/common.md#meaningful-documentation Names exact non-empty string contract.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure JavaScript string check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time type and length check.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless type guard.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length !== 0;
  }

  /**
   * Complete array of strings.
   *
   * @evidence contracts/common.md#principled-implementation Verifies array shape and checks every element is a string.
   * @evidence contracts/common.md#clear-and-simple-design Single string-array guard for source-map and record fields.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects sparse/non-string elements rather than coercing.
   * @evidence contracts/common.md#meaningful-documentation States complete string-array check.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure JavaScript array check.
   * @evidence contracts/performance.md#efficient-algorithms Single linear pass short-circuiting on first non-string element.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless type guard.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isStringList(value: unknown): value is string[] {
    return (
      Array.isArray(value) && value.every((entry) => typeof entry === "string")
    );
  }

  /**
   * Array of non-empty strings (may be empty).
   *
   * @evidence contracts/common.md#principled-implementation Verifies array shape and requires every element to be a non-empty string.
   * @evidence contracts/common.md#clear-and-simple-design Composes `Array.isArray` with `isNonEmptyString`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects empty path strings instead of filtering them out.
   * @evidence contracts/common.md#meaningful-documentation States that an empty list is valid while empty elements are not.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure JavaScript array check.
   * @evidence contracts/performance.md#efficient-algorithms Single linear pass short-circuiting on first invalid entry.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless type guard.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isNonEmptyStringList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(isNonEmptyString);
  }

  /**
   * Producer physical identity: explicit `null` absence or absolute path.
   *
   * @evidence contracts/common.md#principled-implementation Accepts only `null` or a non-empty absolute path string.
   * @evidence contracts/common.md#clear-and-simple-design Single guard for physical-identity wire fields.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects relative paths and non-string values rather than resolving against cwd.
   * @evidence contracts/common.md#meaningful-documentation States exact null-or-absolute contract.
   * @evidence contracts/portability.md#os-neutral-implementation Uses Node `path.isAbsolute` for native absolute-path checks.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time null check and path-prefix inspection.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless type guard.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isPhysicalIdentity(value: unknown): value is string | null {
    return (
      value === null || (isNonEmptyString(value) && path.isAbsolute(value))
    );
  }

  /**
   * Content witness: explicit `null` unavailable marker or SHA-256 digest.
   *
   * @evidence contracts/common.md#principled-implementation Accepts only `null` or a strict 64-hex SHA-256 digest.
   * @evidence contracts/common.md#clear-and-simple-design Single guard combining explicit absence with `isSha256Digest`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects arbitrary strings as content hashes.
   * @evidence contracts/common.md#meaningful-documentation States null-or-SHA-256 contract.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure JavaScript check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time null or bounded regex test.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless type guard.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isContentWitness(value: unknown): value is string | null {
    return value === null || isSha256Digest(value);
  }

  /**
   * Compact lowercase slug describing a proof failure reason.
   *
   * @evidence contracts/common.md#principled-implementation Validates non-empty bounded lowercase alphanumeric/hyphen slugs (`1..64` chars).
   * @evidence contracts/common.md#clear-and-simple-design Single regex check shared across proof-failure maps.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects unbounded or unformatted failure strings.
   * @evidence contracts/common.md#meaningful-documentation Describes slug format constraint.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure ASCII regex match.
   * @evidence contracts/performance.md#efficient-algorithms O(1) bounded regex check.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless type guard.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isProofFailureReason(value: unknown): value is string {
    return typeof value === "string" && PROOF_FAILURE_REASON_RE.test(value);
  }

  /**
   * Dictionary keyed by non-empty (and optionally absolute) path strings.
   *
   * @evidence contracts/common.md#principled-implementation Verifies plain-record shape, own-key non-emptiness, optional `path.isAbsolute`, and entry predicate on every own member.
   * @evidence contracts/common.md#clear-and-simple-design Reusable higher-order dictionary validator replacing per-field loops.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses `Object.hasOwn` to ignore prototype properties and refuses invalid keys/entries fail-closed.
   * @evidence contracts/common.md#meaningful-documentation Documents key non-emptiness, optional absoluteness, and value validator.
   * @evidence contracts/portability.md#os-neutral-implementation Uses Node `path.isAbsolute` when `absolute` is requested.
   * @evidence contracts/performance.md#efficient-algorithms Single own-key pass without allocating `Object.keys`/`Object.values` arrays, exiting on the first invalid entry.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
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

  /**
   * Copy only listed own fields, preserving absence of optional sections.
   *
   * @evidence contracts/common.md#principled-implementation Projects only explicitly allowlisted own properties so unknown wire fields never leak into adopted objects.
   * @evidence contracts/common.md#clear-and-simple-design Single projection loop shared across manifest and record decoders.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses `Object.hasOwn` and never invents absent optional keys.
   * @evidence contracts/common.md#meaningful-documentation States allowlist projection and optional-field absence preservation.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure JavaScript property copy.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the small fixed allowlist length.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Allocates one caller-owned projected record.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing beyond the returned object.
   */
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

  /**
   * Compiler membership extension and output-directory policy.
   *
   * @evidence contracts/common.md#principled-implementation Validates non-empty dot-prefixed extensions without path separators and valid physical identities for `outDir` and `declarationDir`.
   * @evidence contracts/common.md#clear-and-simple-design Single membership wire guard shared by publication decoders.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects bare dots, separator-bearing extensions, and relative output paths.
   * @evidence contracts/common.md#meaningful-documentation Identifies membership policy wire contract.
   * @evidence contracts/portability.md#os-neutral-implementation Checks both `/` and `\` separators in extensions and uses Node `path.isAbsolute` via `isPhysicalIdentity`.
   * @evidence contracts/performance.md#efficient-algorithms Linear in extension list length with short-circuit rejection.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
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

  /**
   * Compiler input observation including optional listing filters.
   *
   * @evidence contracts/common.md#principled-implementation Checks optional `rootExtensions` and `sourceRoot` shapes and delegates core observation validation to `normalizeGraphInputObservation`.
   * @evidence contracts/common.md#clear-and-simple-design Reuses the single observation normalizer instead of duplicating observation variants.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects malformed optional fields and unrecognized observations fail-closed.
   * @evidence contracts/common.md#meaningful-documentation States observation validation scope.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure structural validation over decoded JSON.
   * @evidence contracts/performance.md#efficient-algorithms Linear in optional extension list plus one normalization pass.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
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

  /**
   * Compiler reference graph with all consumed wire sections checked.
   *
   * @evidence contracts/common.md#principled-implementation Validates required adjacency/global/config fields and every optional membership, candidate, hash, realpath, proof-failure, and observation section.
   * @evidence contracts/common.md#clear-and-simple-design Composes primitive WireSchema guards into one graph validator.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects any malformed optional graph section rather than partially accepting it.
   * @evidence contracts/common.md#meaningful-documentation States complete validation of consumed graph wire sections.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates absolute-path validation to `isPhysicalIdentity` and `isCompilerMembership`.
   * @evidence contracts/performance.md#efficient-algorithms Single pass over present graph maps with immediate short-circuit on the first malformed entry.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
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

  /**
   * Single compiler diagnostic record.
   *
   * @evidence contracts/common.md#principled-implementation Validates diagnostic category enum, safe-integer code/span fields, string message, and string-or-null file.
   * @evidence contracts/common.md#clear-and-simple-design Single flat guard for persisted compiler diagnostics.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects unknown categories, non-integer offsets, and missing messages.
   * @evidence contracts/common.md#meaningful-documentation Names diagnostic wire contract.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure structural check on JSON values.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time field validation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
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

  /**
   * Source map v3 record supporting provenance projection.
   *
   * @evidence contracts/common.md#principled-implementation Requires exact version 3, string mappings, string `sources`/`names` arrays, optional string `sourceRoot`, and optional string-or-null `sourcesContent`.
   * @evidence contracts/common.md#clear-and-simple-design Single v3 source-map validator shared by lazy shared-payload readers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects non-v3 or partially malformed maps so readers trigger a fresh compile instead of delivering broken provenance.
   * @evidence contracts/common.md#meaningful-documentation States v3 source-map contract.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure structural JSON check.
   * @evidence contracts/performance.md#efficient-algorithms Linear in source/name/content array lengths with short-circuit rejection.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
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

  /**
   * Stored compiler transformation result in a shared publication manifest.
   *
   * @evidence contracts/common.md#principled-implementation Enforces complete wire validation for success/failure manifests, rejects unshareable workspace/incomplete markers and non-empty host proof failures, and checks every optional dependency, host, manifest, plugin-source, and graph section.
   * @evidence contracts/common.md#clear-and-simple-design Composes all WireSchema sub-guards and `EnvironmentInputDigests.is` at one publication boundary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Refuses any manifest carrying `observationsComplete`, `workspaceReplayRequired`, `workspaceInputs`, or undeclared non-boolean environment markers fail-closed.
   * @evidence contracts/common.md#meaningful-documentation States shared-publication result validation boundary.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates absolute-path validation to `isPathMap`/`isPhysicalIdentity` using Node path semantics.
   * @evidence contracts/performance.md#efficient-algorithms Linear in manifest entries with immediate short-circuit on the first invalid field and zero array copies.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure stateless predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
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
