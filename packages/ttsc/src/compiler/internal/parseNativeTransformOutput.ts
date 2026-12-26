import path from "node:path";

import type { ITtscCompilerDiagnostic } from "../../structures/ITtscCompilerDiagnostic";
import type { ITtscCompilerTransformation } from "../../structures/ITtscCompilerTransformation";
import type { ResidentTransformDelta } from "./ResidentTransformDelta";
import { parseEnvironmentInputs } from "./parseEnvironmentInputs";

/**
 * Parse the JSON envelope written by the native transform host to stdout.
 *
 * The `typescript` field must be a `Record<string, string>`. Any other shape is
 * treated as a protocol error with a specific source-shape message. JSON parse
 * errors instead report the captured stderr, or stdout when stderr is empty.
 *
 * The optional `dependencies`, `dependenciesComplete`, `graph`, `sourceMaps`,
 * and `volatile` fields (see `ITtscCompilerTransformation`) are forwarded when
 * well-formed; entries that do not match the expected shape are dropped rather
 * than failing the transform. The fields are advisory invalidation metadata,
 * not output.
 *
 * Source-keyed records retain literal keys, including names inherited by
 * ordinary JavaScript objects, as enumerable own data properties.
 *
 * Dropping a malformed `dependenciesComplete` member keeps the compiler's graph
 * bound. Losing a dependency has the opposite effect. Withdraw all completeness
 * claims in that case because two source spellings can name the same file and
 * the decoder has no project identity context (#3237).
 *
 * Observation limits have a stricter protocol: completeness is only explicit
 * false, and per-input reasons require absolute native paths and the supported
 * unavailable reason. Invalid limit metadata fails instead of becoming an
 * exemption; omission asserts no completeness. Recorded environment reads are
 * strict too: dropping a malformed entry would hide an input, so a malformed
 * `environmentInputs` section fails the response.
 *
 * @evidence contracts/common.md#principled-implementation Required source output is decoded as an object of strings; advisory members are retained only by their declared shape with literal source keys stored as own data properties, while malformed observation exemptions fail rather than authorize reuse.
 * @evidence contracts/common.md#clear-and-simple-design This decoder owns the wire shape independently of process execution and proof revalidation; private helpers validate the distinct optional sections.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing or malformed source output is never synthesized; omission of optional metadata cannot create observation authority.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish source-shape errors from JSON error context and explain advisory filtering, literal source-key retention and stricter observation limits; returned fields distinguish source text from producer claims.
 * @evidence contracts/portability.md#os-neutral-implementation Host proof paths use native path.isAbsolute and path.resolve; graph keys retain compiler spellings. Decoding opens no file or process and applies no platform case folding.
 * @evidence contracts/performance.md#efficient-algorithms JSON decoding and bounded section scans take time and request space linear in envelope bytes, keys and list members; Object.keys emptiness checks add linear scans without changing that bound, and predicate consistency checks inspect fixed fields without rereading directory-list members.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each captured producer response is independently decoded; the function retains no result or validity proof for later requests.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Decoded records are request-owned and transfer to the caller; no response history, watcher or native handle survives in the decoder.
 */
export function parseNativeTransformOutput(
  /** Captured standard output containing the native JSON envelope. */
  stdout: string,
  /** Captured standard error used when no JSON response can be decoded. */
  stderr: string,
): {
  /** Advisory per-file dependency lists. */
  dependencies?: Record<string, string[]>;
  /** Files the producer declares dependency-complete. */
  dependenciesComplete?: string[];
  /** A filtered dependency report cannot support a later completeness claim. */
  dependenciesIncomplete?: true;
  /** Present when the answer lists only differences from a held one. */
  delta?: ResidentTransformDelta;
  /** Diagnostic entries reported by the native response. */
  diagnostics: ITtscCompilerDiagnostic[];
  /** Environment variables the plugins read, with the value or null. */
  environmentInputs?: Record<string, string | null>;
  /** Advisory compiler graph and its recorded witnesses. */
  graph?: ITtscCompilerTransformation.IReferenceGraph;
  /** Raw-content or unavailable-state host witnesses. */
  hostInputHashes?: Record<string, string | null>;
  /** Native physical-target or unavailable-state host witnesses. */
  hostInputRealpaths?: Record<string, string | null>;
  /** Explicit reports that host observation was unavailable. */
  hostInputProofFailures?: Record<string, "observation-unavailable">;
  /** Host input paths whose proof must be checked by the caller. */
  hostInputs?: string[];
  /** Explicit false withdraws complete observation authority. */
  observationsComplete?: false;
  /** Validated maps for returned TypeScript source texts. */
  sourceMaps?: Record<string, ITtscCompilerTransformation.ISourceMap>;
  /** Required transformed TypeScript source texts. */
  typescript: Record<string, string>;
  /** Producer-selected sources unsuitable for stable reuse. */
  volatile?: string[];
} {
  try {
    const parsed = JSON.parse(stdout) as {
      dependencies?: unknown;
      dependenciesComplete?: string[];
      delta?: unknown;
      diagnostics?: ITtscCompilerDiagnostic[];
      environmentInputs?: unknown;
      graph?: ITtscCompilerTransformation.IReferenceGraph;
      hostInputHashes?: Record<string, string | null>;
      hostInputRealpaths?: Record<string, string | null>;
      hostInputProofFailures?: unknown;
      hostInputs?: string[];
      observationsComplete?: unknown;
      sourceMaps?: unknown;
      typescript?: Record<string, string>;
      volatile?: string[];
    };
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      !isTextRecord(parsed.typescript)
    ) {
      throw new Error(
        "ttsc: native transform host did not return a TypeScript source map",
      );
    }
    if (
      parsed.observationsComplete !== undefined &&
      parsed.observationsComplete !== false
    ) {
      throw new Error("ttsc: invalid native observation-completeness marker");
    }
    const hostInputProofFailures = parseObservationUnavailable(
      parsed.hostInputProofFailures,
    );
    const delta = parseDelta(parsed.delta);
    const dependencies = parseDependencyLists(
      parsed.dependencies,
      delta !== undefined,
    );
    const dependenciesComplete = dependencies.dependenciesIncomplete
      ? undefined
      : parseFileList(parsed.dependenciesComplete);
    const graph = parseReferenceGraph(parsed.graph);
    const environmentInputs = parseEnvironmentInputs(parsed.environmentInputs);
    const hostInputHashes = parseHostInputHashes(parsed.hostInputHashes);
    const hostInputRealpaths = parseHostInputRealpaths(
      parsed.hostInputRealpaths,
    );
    const hostInputs = parseFileList(parsed.hostInputs);
    const sourceMaps = parseSourceMaps(parsed.sourceMaps, parsed.typescript);
    const volatile = parseFileList(parsed.volatile);
    return {
      ...(delta === undefined ? {} : { delta }),
      ...dependencies,
      ...(dependenciesComplete === undefined ? {} : { dependenciesComplete }),
      ...(environmentInputs === undefined ? {} : { environmentInputs }),
      ...(graph === undefined ? {} : { graph }),
      ...(hostInputHashes === undefined ? {} : { hostInputHashes }),
      ...(hostInputRealpaths === undefined ? {} : { hostInputRealpaths }),
      ...(hostInputProofFailures === undefined
        ? {}
        : { hostInputProofFailures }),
      ...(parsed.observationsComplete === false
        ? { observationsComplete: false as const }
        : {}),
      ...(hostInputs === undefined ? {} : { hostInputs }),
      ...(sourceMaps === undefined ? {} : { sourceMaps }),
      ...(volatile === undefined ? {} : { volatile }),
      diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics : [],
      typescript: parsed.typescript,
    };
  } catch (error) {
    if (error instanceof Error && !(error instanceof SyntaxError)) {
      throw error;
    }
    throw new Error(
      (stderr || stdout).trim() ||
        "ttsc: native transform host returned no output",
    );
  }
}

/**
 * Decode a resident answer's difference marker. A malformed marker fails, since
 * reading a partial answer as a whole one would drop every unchanged file.
 */
function parseDelta(value: unknown): ResidentTransformDelta | undefined {
  if (value === undefined) return undefined;
  const record = value as Partial<
    Record<keyof ResidentTransformDelta, unknown>
  >;
  const lists = (entries: unknown): entries is string[] =>
    Array.isArray(entries) &&
    entries.every((entry) => typeof entry === "string");
  if (
    typeof value !== "object" ||
    value === null ||
    typeof record.base !== "string" ||
    (record.same !== undefined && !lists(record.same)) ||
    (record.removed !== undefined &&
      (typeof record.removed !== "object" ||
        record.removed === null ||
        Array.isArray(record.removed) ||
        !Object.values(record.removed).every(lists)))
  ) {
    throw new Error("ttsc: invalid resident transform difference");
  }
  return {
    base: record.base,
    ...(record.removed === undefined
      ? {}
      : { removed: record.removed as Record<string, string[]> }),
    ...(record.same === undefined ? {} : { same: record.same as string[] }),
  };
}

/**
 * Decode only explicit producer reports of unavailable host observation.
 * Absolute native input keys and the one supported reason are required;
 * malformed reports fail rather than weakening mutation admission.
 */
function parseObservationUnavailable(
  value: unknown,
): Record<string, "observation-unavailable"> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("ttsc: invalid native host-observation failure record");
  }
  const output: Record<string, "observation-unavailable"> = Object.create(null);
  for (const [file, reason] of Object.entries(value)) {
    if (!path.isAbsolute(file) || reason !== "observation-unavailable") {
      throw new Error("ttsc: invalid native host-observation failure entry");
    }
    output[path.resolve(file)] = reason;
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

/**
 * Parse the envelope's per-file source maps.
 *
 * An entry survives only when it is a version 3 map with string `mappings`,
 * string `sources` and `names`, and a `sourcesContent` of strings or nulls, for
 * a file the envelope also carries text for. Anything else is dropped: a map a
 * consumer cannot read is no better than none.
 */
function parseSourceMaps(
  value: unknown,
  typescript: Record<string, string>,
): Record<string, ITtscCompilerTransformation.ISourceMap> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const isStrings = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every((entry) => typeof entry === "string");
  const output: Record<string, ITtscCompilerTransformation.ISourceMap> = {};
  for (const [file, map] of Object.entries(value)) {
    if (
      !Object.prototype.hasOwnProperty.call(typescript, file) ||
      typeof map !== "object" ||
      map === null
    ) {
      continue;
    }
    const candidate = map as Record<string, unknown>;
    if (
      candidate.version !== 3 ||
      typeof candidate.mappings !== "string" ||
      !isStrings(candidate.sources) ||
      !isStrings(candidate.names) ||
      (candidate.file !== undefined && typeof candidate.file !== "string") ||
      (candidate.sourceRoot !== undefined &&
        typeof candidate.sourceRoot !== "string") ||
      (candidate.sourcesContent !== undefined &&
        !(
          Array.isArray(candidate.sourcesContent) &&
          candidate.sourcesContent.every(
            (entry) => entry === null || typeof entry === "string",
          )
        ))
    ) {
      continue;
    }
    storeRecordEntry(
      output,
      file,
      candidate as unknown as ITtscCompilerTransformation.ISourceMap,
    );
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

/** Parse native evaluation-time SHA-256/null host-input fingerprints. */
function parseHostInputHashes(
  value: unknown,
): Record<string, string | null> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const output: Record<string, string | null> = {};
  for (const [file, hash] of Object.entries(value)) {
    if (
      !path.isAbsolute(file) ||
      (hash !== null &&
        (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)))
    ) {
      continue;
    }
    output[path.resolve(file)] = hash;
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

/** Parse native evaluation-time realpath/null host-input identities. */
function parseHostInputRealpaths(
  value: unknown,
): Record<string, string | null> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const output: Record<string, string | null> = {};
  for (const [file, realpath] of Object.entries(value)) {
    if (
      !path.isAbsolute(file) ||
      (realpath !== null &&
        (typeof realpath !== "string" || !path.isAbsolute(realpath)))
    ) {
      continue;
    }
    output[path.resolve(file)] =
      realpath === null ? null : path.resolve(realpath as string);
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

/**
 * Keep usable dependency names and report any loss to the lineage owner. An
 * explicit empty list replaces a previous list in a difference.
 */
function parseDependencyLists(
  value: unknown,
  difference: boolean,
): {
  dependencies?: Record<string, string[]>;
  dependenciesIncomplete?: true;
} {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { dependenciesIncomplete: true };
  }
  let incomplete = false;
  let output: Record<string, string[]> | undefined;
  for (const [key, entries] of Object.entries(value)) {
    if (key.length === 0 || !Array.isArray(entries)) {
      incomplete = true;
      continue;
    }
    const files = entries.filter(
      (entry): entry is string => typeof entry === "string" && entry !== "",
    );
    if (files.length !== entries.length) incomplete = true;
    if (files.length !== 0 || difference)
      storeRecordEntry((output ??= {}), key, files);
  }
  return {
    ...(output === undefined ? {} : { dependencies: output }),
    ...(incomplete ? { dependenciesIncomplete: true as const } : {}),
  };
}

/**
 * Normalize graph adjacency while retaining every well-formed node key.
 *
 * A leaf is intentionally encoded as an empty target array. Its key still
 * declares graph membership and lets persistent hosts bind the compiler-time
 * input proof for that source. A node needs a non-empty source key and an array
 * value; invalid array members are filtered without erasing a valid node.
 */
function parseGraphEdges(value: unknown): Record<string, string[]> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const output: Record<string, string[]> = {};
  for (const [key, entries] of Object.entries(value)) {
    if (key.length === 0 || !Array.isArray(entries)) {
      continue;
    }
    storeRecordEntry(
      output,
      key,
      entries.filter((entry): entry is string => typeof entry === "string"),
    );
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

/**
 * Normalize the optional `graph` envelope section with the same tolerance as
 * `dependencies`: non-object sections are dropped, empty source keys and edge
 * entries that are not arrays are dropped, and non-string list members are
 * filtered. Empty arrays remain as graph nodes because leaf membership binds
 * compiler input proof. A section carrying nothing usable collapses to
 * `undefined`.
 *
 * Optional resolver-input members are left off when empty. A consumer that
 * narrows on their declared optional types therefore sees the same shape from
 * the decoded envelope and the wire.
 *
 * @evidence contracts/common.md#principled-implementation Normalized adjacency preserves leaf membership while optional resolver, content, physical and predicate reports retain their distinct proof meanings. Malformed predicate reports carry explicit failures; decoding supplies observations rather than current-state or completeness authority.
 * @evidence contracts/common.md#clear-and-simple-design One graph decoder composes the existing list, map and predicate decoders and omits absent optional channels. Native capture and later generation validation remain separate owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No source read, new Program or guessed witness repairs unavailable data. Empty unusable sections remain absent, conflicting predicate observations remain failures, and the compiler case policy comes only from an actual boolean report.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state tolerant graph normalization, leaf retention and optional channel shapes, separating wire decoding from behavioral acceptance.
 * @evidence contracts/performance.md#efficient-algorithms Decoding enumerates the supplied graph maps and lists, copies accepted members and normalizes predicate records. Work includes their field/path/value bytes and delegated native-path text checks, with temporary entry arrays and output maps proportional to accepted and inspected populations; no payload ceiling is imposed here.
 * @evidence contracts/performance.md#reuse-equivalent-work Each call decodes its supplied wire record without retaining a previous answer. Recorded witnesses transfer unchanged in meaning to the generation consumer, which separately proves whether the actual inputs still match.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Temporary enumeration arrays and parsed maps are call-owned; the returned DTO transfers to its caller without a historical cache, descriptor or task. The input wire value remains caller-owned and no byte or member cap is added.
 * @evidence contracts/portability.md#os-neutral-implementation Logical graph keys retain compiler protocol spelling; delegated physical/predicate decoding uses native path validation, and reported case policy is preserved rather than inferred from the OS. Decoding performs no filesystem observation or fixture-specific path substitution.
 */
export function parseReferenceGraph(
  value: unknown,
): ITtscCompilerTransformation.IReferenceGraph | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const section = value as {
    compilationSnapshot?: unknown;
    candidates?: unknown;
    configs?: unknown;
    edges?: unknown;
    globals?: unknown;
    inputHashes?: unknown;
    inputObservations?: unknown;
    inputProofFailures?: unknown;
    inputRealpaths?: unknown;
    resolutionInputs?: unknown;
    contentMapperInputs?: unknown;
    membership?: unknown;
    useCaseSensitiveFileNames?: unknown;
  };
  const { dependencies: candidates } = parseDependencyLists(
    section.candidates,
    false,
  );
  const edges = parseGraphEdges(section.edges) ?? {};
  const globals = parseFileList(section.globals) ?? [];
  const configs = parseFileList(section.configs) ?? [];
  const resolutionInputs = parseFileList(section.resolutionInputs) ?? [];
  if (
    section.contentMapperInputs !== undefined &&
    (!Array.isArray(section.contentMapperInputs) ||
      section.contentMapperInputs.some(
        (input) => typeof input !== "string" || input.length === 0,
      ))
  )
    throw new Error("ttsc: invalid native content mapper inputs");
  const contentMapperInputs = parseFileList(section.contentMapperInputs) ?? [];
  let membership: ITtscCompilerTransformation.IReferenceGraph["membership"];
  if (section.membership !== undefined) {
    const value = section.membership as Record<string, unknown> | null;
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      !Array.isArray(value.inputExtensions) ||
      value.inputExtensions.length === 0 ||
      value.inputExtensions.some(
        (item) =>
          typeof item !== "string" ||
          item.length <= 1 ||
          !item.startsWith(".") ||
          item.includes("/") ||
          item.includes("\\"),
      ) ||
      ![value.outDir, value.declarationDir].every(
        (item) =>
          item === null || (typeof item === "string" && path.isAbsolute(item)),
      )
    )
      throw new Error("ttsc: invalid native compiler membership policy");
    membership = {
      inputExtensions: [...value.inputExtensions] as string[],
      outDir: value.outDir as string | null,
      declarationDir: value.declarationDir as string | null,
    };
  }
  const inputHashes = parseGraphInputHashes(section.inputHashes);
  const parsedInputObservations = parseGraphInputObservations(
    section.inputObservations,
  );
  const reportedInputProofFailures = parseGraphInputProofFailures(
    section.inputProofFailures,
  );
  const inputProofFailures = {
    ...reportedInputProofFailures,
    ...parsedInputObservations.failures,
  };
  const inputRealpaths = parseGraphInputRealpaths(section.inputRealpaths);
  if (
    candidates === undefined &&
    Object.keys(edges).length === 0 &&
    globals.length === 0 &&
    configs.length === 0 &&
    resolutionInputs.length === 0 &&
    contentMapperInputs.length === 0 &&
    membership === undefined
  ) {
    return undefined;
  }
  return {
    ...(candidates === undefined ? {} : { candidates }),
    ...(typeof section.compilationSnapshot === "string" &&
    section.compilationSnapshot.length !== 0
      ? { compilationSnapshot: section.compilationSnapshot }
      : {}),
    configs,
    edges,
    globals,
    ...(resolutionInputs.length === 0 ? {} : { resolutionInputs }),
    ...(contentMapperInputs.length === 0 ? {} : { contentMapperInputs }),
    ...(membership === undefined ? {} : { membership }),
    ...(inputHashes === undefined ? {} : { inputHashes }),
    ...(parsedInputObservations.observations === undefined
      ? {}
      : { inputObservations: parsedInputObservations.observations }),
    ...(Object.keys(inputProofFailures).length === 0
      ? {}
      : { inputProofFailures }),
    ...(inputRealpaths === undefined ? {} : { inputRealpaths }),
    // The compiler's case policy, kept only as the boolean it reports.
    ...(typeof section.useCaseSensitiveFileNames === "boolean"
      ? { useCaseSensitiveFileNames: section.useCaseSensitiveFileNames }
      : {}),
  };
}

/**
 * Parse path-keyed predicate observations and retain malformed entries as
 * failures. The native compile envelope's complete observation population uses
 * the same predicate grammar as a graph's, so it is parsed here too.
 *
 * @evidence contracts/common.md#principled-implementation Each entry is admitted only when every member it carries has the predicate grammar; a malformed or self-contradictory entry is reported as a failure under its key instead of being dropped, so a consumer cannot mistake a partial population for a complete one.
 * @evidence contracts/common.md#clear-and-simple-design One parser serves the graph section and the complete population, which share one wire shape.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An empty key names no path. Record its failure so an otherwise valid subset cannot authorize a hit (#3297).
 * @evidence contracts/common.md#meaningful-documentation The prose states both producers and the retained-failure rule.
 * @evidence contracts/portability.md#os-neutral-implementation Keys stay the producer's spellings; physical paths inside predicates must be absolute under the host's native grammar.
 * @evidence contracts/performance.md#efficient-algorithms One pass over E entries with constant work per predicate member.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Decoding supplied data coordinates no shared work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned records belong to the caller; nothing is retained.
 */
export function parseGraphInputObservations(value: unknown): {
  failures?: Record<string, string>;
  observations?: Record<string, ITtscCompilerTransformation.IInputObservation>;
} {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const failures: Record<string, string> = {};
  const observations: Record<
    string,
    ITtscCompilerTransformation.IInputObservation
  > = {};
  for (const [file, entry] of Object.entries(value)) {
    const parsed =
      file.length === 0 ? "malformed" : parseGraphInputObservation(entry);
    if (parsed === "malformed" || parsed === "conflicting") {
      storeRecordEntry(failures, file, `${parsed}-observation`);
    } else {
      storeRecordEntry(observations, file, parsed);
    }
  }
  return {
    ...(Object.keys(failures).length === 0 ? {} : { failures }),
    ...(Object.keys(observations).length === 0 ? {} : { observations }),
  };
}

/** Parse one predicate observation without guessing around a malformed member. */
function parseGraphInputObservation(
  value: unknown,
): ITtscCompilerTransformation.IInputObservation | "conflicting" | "malformed" {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "malformed";
  }
  const entry = value as Record<string, unknown>;
  const observation: ITtscCompilerTransformation.IInputObservation = {};
  if (Object.prototype.hasOwnProperty.call(entry, "nativePredicates")) {
    if (
      !Array.isArray(entry.nativePredicates) ||
      entry.nativePredicates.length === 0
    )
      return "malformed";
    const native: NonNullable<
      ITtscCompilerTransformation.IInputObservation["nativePredicates"]
    > = [];
    const kinds = new Set<string>();
    for (let index = 0; index < entry.nativePredicates.length; index++) {
      const value = entry.nativePredicates[index];
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return "malformed";
      const predicate = value as Record<string, unknown>;
      if (
        predicate.version !== 1 ||
        !["file", "directory", "entry", "optional-file"].includes(
          predicate.kind as string,
        ) ||
        typeof predicate.digest !== "string" ||
        !/^[0-9a-f]{64}$/.test(predicate.digest) ||
        typeof predicate.identityStable !== "boolean" ||
        !["cache", "watch"].includes(predicate.scope as string) ||
        (predicate.realpath !== null &&
          (typeof predicate.realpath !== "string" ||
            !path.isAbsolute(predicate.realpath))) ||
        kinds.has(`${predicate.kind}:${predicate.scope}`)
      )
        return "malformed";
      kinds.add(`${predicate.kind}:${predicate.scope}`);
      native.push({
        version: 1,
        kind: predicate.kind as
          | "file"
          | "directory"
          | "entry"
          | "optional-file",
        digest: predicate.digest,
        identityStable: predicate.identityStable,
        realpath: predicate.realpath as string | null,
        scope: predicate.scope as "cache" | "watch",
      });
    }
    observation.nativePredicates = native;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "accessibleEntries")) {
    const accessible = entry.accessibleEntries;
    if (
      typeof accessible !== "object" ||
      accessible === null ||
      Array.isArray(accessible)
    ) {
      return "malformed";
    }
    const lists = accessible as Record<string, unknown>;
    if (
      !Array.isArray(lists.directories) ||
      !lists.directories.every(
        (name): name is string => typeof name === "string",
      ) ||
      !Array.isArray(lists.files) ||
      !lists.files.every((name): name is string => typeof name === "string")
    ) {
      return "malformed";
    }
    observation.accessibleEntries = {
      directories: [...lists.directories],
      files: [...lists.files],
    };
  }
  if (Object.prototype.hasOwnProperty.call(entry, "fileExists")) {
    if (typeof entry.fileExists !== "boolean") return "malformed";
    observation.fileExists = entry.fileExists;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "directoryExists")) {
    if (typeof entry.directoryExists !== "boolean") return "malformed";
    observation.directoryExists = entry.directoryExists;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "stat")) {
    if (!["directory", "file", "missing"].includes(entry.stat as string)) {
      return "malformed";
    }
    observation.stat = entry.stat as "directory" | "file" | "missing";
  }
  if (Object.prototype.hasOwnProperty.call(entry, "readFile")) {
    const read = entry.readFile;
    if (typeof read !== "object" || read === null || Array.isArray(read)) {
      return "malformed";
    }
    const result = read as Record<string, unknown>;
    if (result.ok === false && result.hash === undefined) {
      observation.readFile = { ok: false };
    } else if (
      result.ok === true &&
      typeof result.hash === "string" &&
      /^[0-9a-f]{64}$/.test(result.hash)
    ) {
      observation.readFile = { hash: result.hash, ok: true };
    } else {
      return "malformed";
    }
  }
  if (Object.prototype.hasOwnProperty.call(entry, "realpath")) {
    const realpath = entry.realpath;
    if (
      typeof realpath !== "object" ||
      realpath === null ||
      Array.isArray(realpath)
    ) {
      return "malformed";
    }
    const result = realpath as Record<string, unknown>;
    if (result.ok === false && result.path === undefined) {
      observation.realpath = { ok: false };
    } else if (
      result.ok === true &&
      typeof result.path === "string" &&
      path.isAbsolute(result.path)
    ) {
      observation.realpath = { ok: true, path: path.resolve(result.path) };
    } else {
      return "malformed";
    }
  }
  if (Object.keys(observation).length === 0) return "malformed";
  return graphInputObservationCompatible(observation)
    ? observation
    : "conflicting";
}

/** Whether one predicate set can describe a single stable filesystem state. */
function graphInputObservationCompatible(
  observation: ITtscCompilerTransformation.IInputObservation,
): boolean {
  const { accessibleEntries, directoryExists, fileExists, readFile, stat } =
    observation;
  const hasAccessibleEntries =
    accessibleEntries !== undefined &&
    (accessibleEntries.directories.length !== 0 ||
      accessibleEntries.files.length !== 0);
  if (
    hasAccessibleEntries &&
    (fileExists === true ||
      directoryExists === false ||
      (stat !== undefined && stat !== "directory") ||
      readFile?.ok === true)
  ) {
    return false;
  }
  if (fileExists === true && directoryExists === true) return false;
  if (
    stat === "directory" &&
    (fileExists === true || directoryExists === false)
  ) {
    return false;
  }
  if (stat === "file" && (fileExists === false || directoryExists === true)) {
    return false;
  }
  if (stat === "missing" && (fileExists === true || directoryExists === true)) {
    return false;
  }
  if (
    readFile?.ok === true &&
    (fileExists === false ||
      directoryExists === true ||
      (stat !== undefined && stat !== "file"))
  ) {
    return false;
  }
  return true;
}

/** Parse graph-keyed machine-readable compiler proof-failure reasons. */
function parseGraphInputProofFailures(
  value: unknown,
): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const output: Record<string, string> = {};
  for (const [file, reason] of Object.entries(value)) {
    if (
      file.length === 0 ||
      typeof reason !== "string" ||
      !/^[a-z0-9-]{1,64}$/.test(reason)
    ) {
      continue;
    }
    storeRecordEntry(output, file, reason);
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

/** Parse graph-keyed compiler-time content/null observations. */
function parseGraphInputHashes(
  value: unknown,
): Record<string, string | null> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const output: Record<string, string | null> = {};
  for (const [file, hash] of Object.entries(value)) {
    if (
      file.length === 0 ||
      (hash !== null &&
        (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)))
    ) {
      continue;
    }
    storeRecordEntry(output, file, hash);
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

/** Parse graph-keyed compiler-time physical/null identities. */
function parseGraphInputRealpaths(
  value: unknown,
): Record<string, string | null> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const output: Record<string, string | null> = {};
  for (const [file, realpath] of Object.entries(value)) {
    if (
      file.length === 0 ||
      (realpath !== null &&
        (typeof realpath !== "string" || !path.isAbsolute(realpath)))
    ) {
      continue;
    }
    storeRecordEntry(
      output,
      file,
      realpath === null ? null : path.resolve(realpath),
    );
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

/**
 * Normalize an optional string-list envelope field (`dependenciesComplete`,
 * `hostInputs`, `volatile`, and the `globals`/`configs` graph sections), or
 * `undefined` when absent or carrying nothing usable.
 */
function parseFileList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const files = value.filter(
    (entry): entry is string => typeof entry === "string" && entry.length !== 0,
  );
  return files.length === 0 ? undefined : files;
}

/**
 * Retain a literal wire key without invoking an inherited setter. The ordinary
 * record prototype and mutable, enumerable property shape remain compatible
 * with existing consumers and JSON serialization.
 */
function storeRecordEntry<T>(
  record: Record<string, T>,
  key: string,
  value: T,
): void {
  Object.defineProperty(record, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
}

/** Type guard: true when `value` is a non-null, non-array object of strings. */
function isTextRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}
