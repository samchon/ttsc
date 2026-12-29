import fs from "node:fs";
import path from "node:path";
import { EnvironmentInputDigests } from "ttsc/internal/compiler-input";

import { normalizeGraphInputObservation } from "../transform/envelope/normalizeGraphInputObservation";
import { InputStateHash } from "../transform/inputs/InputStateHash";
import type { TtscProjectRecord } from "./TtscProjectRecord";

/**
 * Read a project record (`projectRecordFile`) back, or nothing for a file that
 * is absent, unreadable, or not a record: such a file names no project and no
 * signal to continue. A build start moves one that is there, since no proof can
 * run over it (`refreshProjectRecordFiles`), and the next generation's delivery
 * writes it whole.
 *
 * Validate the optional invocation witness, consumed input codecs and
 * membership policy before exposing the parsed record. Workspace observations
 * exist only in live deliveries. Only the observer chooses the root membership
 * codec (#3477).
 *
 * @evidence contracts/common.md#principled-implementation Structural guards validate each consumed codec and membership policy, reject live workspace evidence and reserve the root codec for the observer. Predicate proof uses the producer-schema normalizer.
 * @evidence contracts/common.md#clear-and-simple-design This disk boundary owns untrusted JSON parsing and small schema predicates; filesystem replay and state-change decisions remain with the existing record consumers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Null states, arrays masquerading as dictionaries and malformed policy lists cannot become apparently valid evidence that crashes or misdirects a later observer.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain absent or unreadable records, nested validation and the next-delivery replacement policy; private helper comments state each consumed schema boundary.
 * @evidence contracts/portability.md#os-neutral-implementation Native UTF-8 reading observes the host record file; absence, access denial and partial in-place writes all produce unavailable evidence without guessing a platform-specific missing-file cause.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources readFileSync returns before the function does, so no handle outlives the call, and the parsed record belongs to the caller.
 * @evidence contracts/performance.md#efficient-algorithms
 *   One native read/JSON parse processes record bytes. Input values, policy
 *   lists and predicate lists are checked linearly, including delegated native
 *   realpath-spelling normalization and temporary normalized predicate arrays;
 *   direct own-key iteration refuses malformed inputs immediately without
 *   allocating an intermediate value array.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Every call observes current file bytes and owns its decoded result; this
 *   reader coordinates no cross-call cache. Reusing a parse would require fresh
 *   byte equivalence rather than assuming that a prior record still holds.
 */
export function readProjectRecordFile(
  file: string,
): TtscProjectRecord | undefined {
  let record: unknown;
  try {
    record = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(record)) return undefined;
  const candidate = record;
  if (
    typeof candidate.tsconfig !== "string" ||
    typeof candidate.root !== "string" ||
    typeof candidate.signal !== "number" ||
    !Number.isFinite(candidate.signal) ||
    !isInputEvidenceMap(candidate.inputs, candidate.directoryProof === true) ||
    !isMembership(candidate.membership) ||
    (candidate.membership !== null && "codec" in candidate.membership) ||
    (candidate.compilerArguments !== undefined &&
      !isCompilerArguments(candidate.compilerArguments)) ||
    (candidate.dependencies !== undefined &&
      !isStrings(candidate.dependencies)) ||
    (candidate.environmentInputs !== undefined &&
      !EnvironmentInputDigests.is(candidate.environmentInputs)) ||
    (candidate.globals !== undefined && !isStrings(candidate.globals)) ||
    (candidate.recoveryTree !== undefined &&
      !isRecoveryTree(candidate.recoveryTree)) ||
    (candidate.routed !== undefined && !isStrings(candidate.routed)) ||
    (candidate.told !== undefined && candidate.told !== true) ||
    (candidate.workspaceReplayRequired !== undefined &&
      candidate.workspaceReplayRequired !== true)
  ) {
    return undefined;
  }
  return {
    ...(candidate.compilerArguments === undefined
      ? {}
      : { compilerArguments: candidate.compilerArguments }),
    ...(candidate.dependencies === undefined
      ? {}
      : { dependencies: candidate.dependencies }),
    ...(candidate.environmentInputs === undefined
      ? {}
      : { environmentInputs: candidate.environmentInputs }),
    ...(candidate.globals === undefined ? {} : { globals: candidate.globals }),
    inputs: candidate.inputs,
    membership:
      candidate.membership === null
        ? null
        : {
            digest: candidate.membership.digest,
            directories: candidate.membership.directories,
            policy: candidate.membership.policy,
          },
    ...(candidate.privateStorage === true
      ? { privateStorage: true as const }
      : {}),
    ...(candidate.recoveryTree === undefined
      ? {}
      : { recoveryTree: candidate.recoveryTree }),
    ...(candidate.routed === undefined ? {} : { routed: candidate.routed }),
    ...(candidate.workspaceReplayRequired === true
      ? { workspaceReplayRequired: true as const }
      : {}),
    root: candidate.root,
    signal: candidate.signal,
    ...(candidate.told === true ? { told: true as const } : {}),
    tsconfig: candidate.tsconfig,
  };
}

/** The adapter's optional failed compiler source observation. */
function isRecoveryTree(
  value: unknown,
): value is NonNullable<TtscProjectRecord["recoveryTree"]> {
  return (
    isRecord(value) &&
    typeof value.file === "string" &&
    path.isAbsolute(value.file) &&
    (value.digest === null ||
      (typeof value.digest === "string" && /^[0-9a-f]{64}$/.test(value.digest)))
  );
}

/** A JSON dictionary, excluding arrays and null. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A complete string list, rather than a list with some readable members. */
function isStrings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

/** The membership fields consumed by root-pattern and exclusion replay. */
function isPolicy(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !isStrings(value.excludedDirectories) ||
    !isStrings(value.inputExtensions) ||
    !isStrings(value.sources) ||
    (value.useCaseSensitiveFileNames !== undefined &&
      typeof value.useCaseSensitiveFileNames !== "boolean")
  )
    return false;
  const specs = value.rootFileSpecs;
  if (specs !== undefined) {
    if (
      !isRecord(specs) ||
      !isStrings(specs.files) ||
      !isStrings(specs.include) ||
      (specs.exclude !== undefined && !isStrings(specs.exclude))
    )
      return false;
    const root = specs.root;
    if (
      root !== undefined &&
      (!isRecord(root) ||
        typeof root.path !== "string" ||
        typeof root.realpath !== "string" ||
        (root.nativepath !== undefined && typeof root.nativepath !== "string"))
    )
      return false;
  }
  const extensionOrigins = value.extensionOptionOrigins;
  if (
    extensionOrigins !== undefined &&
    (!isRecord(extensionOrigins) ||
      !isStrings(extensionOrigins.mapperExtensions) ||
      ["allowJs", "checkJs", "resolveJsonModule"].some(
        (key) =>
          extensionOrigins[key] !== undefined &&
          typeof extensionOrigins[key] !== "boolean",
      ) ||
      ["module", "moduleResolution"].some(
        (key) =>
          extensionOrigins[key] !== undefined &&
          typeof extensionOrigins[key] !== "string",
      ))
  )
    return false;
  const origins = value.directoryExclusionOrigins;
  return (
    origins === undefined ||
    (isRecord(origins) &&
      isStrings(origins.exclude) &&
      (origins.declarationDir === undefined ||
        typeof origins.declarationDir === "string") &&
      (origins.outDir === undefined || typeof origins.outDir === "string") &&
      (origins.useImplicitOutputExclusions === undefined ||
        typeof origins.useImplicitOutputExclusions === "boolean"))
  );
}

/** The optional walk proof paired with its exact replay policy. */
function isMembership(
  value: unknown,
): value is TtscProjectRecord["membership"] {
  return (
    value === null ||
    (isRecord(value) &&
      typeof value.digest === "string" &&
      isStrings(value.directories) &&
      isPolicy(value.policy))
  );
}

/** Every state codec the observer and detached record proof consume. */
function isInputState(value: unknown): boolean {
  if (!isRecord(value)) return false;
  switch (value.codec) {
    case "host":
      return (
        typeof value.hash === "string" &&
        (value.manifest === undefined || typeof value.manifest === "string")
      );
    case "graph":
      return (
        typeof value.hash === "string" &&
        (value.realpath === null || typeof value.realpath === "string")
      );
    case "predicates":
      return normalizeGraphInputObservation(value.observation) !== undefined;
    case "tree":
      return typeof value.digest === "string";
    case "membership":
      return isMembership(value);
    default:
      return false;
  }
}

/** Input identity and absence facts together with any captured codec state. */
function isInputEvidence(
  value: unknown,
): value is TtscProjectRecord["inputs"][string] {
  return (
    isRecord(value) &&
    value.workspace === undefined &&
    typeof value.identity === "string" &&
    typeof value.missing === "boolean" &&
    (value.unavailable === undefined ||
      value.unavailable === "missing" ||
      value.unavailable === "not-file") &&
    (value.state === undefined || isInputState(value.state))
  );
}

/** Reject older untyped marker rows. Their original kind is unknown (#3343). */
function isInputEvidenceMap(
  value: unknown,
  directoryProof: boolean,
): value is TtscProjectRecord["inputs"] {
  if (!isRecord(value)) return false;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const entry = value[key];
    if (!isInputEvidence(entry)) return false;
    const state = entry.state;
    if (
      !directoryProof &&
      (state?.codec === "host" || state?.codec === "graph") &&
      state.hash === InputStateHash.directory
    )
      return false;
  }
  return true;
}

/** Argument transport identity and the explicit policy needed for replay. */
function isCompilerArguments(
  value: unknown,
): value is NonNullable<TtscProjectRecord["compilerArguments"]> {
  return (
    isRecord(value) &&
    typeof value.identity === "string" &&
    /^[0-9a-f]{64}$/.test(value.identity) &&
    (value.wholeEnvironment === undefined ||
      (typeof value.wholeEnvironment === "string" &&
        /^[0-9a-f]{64}$/.test(value.wholeEnvironment))) &&
    (value.runExternalCode === undefined ||
      typeof value.runExternalCode === "boolean")
  );
}
