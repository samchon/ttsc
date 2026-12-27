import { isDeepStrictEqual } from "node:util";
import {
  compilerInputHashes,
  listCompilerEntries,
  nativeInputPredicateState,
} from "ttsc/internal/compiler-input";
import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { createHostPathIdentityContext } from "../filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../filesystem/pathIdentityKey";
import { InputStateHash } from "../inputs/InputStateHash";
import { compilerInputRealpathObservation } from "../inputs/compilerInputRealpathObservation";
import { compilerStatKind } from "../inputs/compilerStatKind";
import { pluginSourceState } from "../inputs/pluginSourceState";
import { hashText } from "../utils/hashText";
import { MISSING_INPUT_STATE } from "../validation/MISSING_INPUT_STATE";
import type { TtscWatchInputBaseline } from "./TtscWatchInputBaseline";

/**
 * Capture a batch through two independently fresh native observation phases. A
 * phase shares path/case observations only within this synchronous batch; the
 * second phase has a new identity context and rereads every input. Nothing
 * survives this call. Changed captures or escaping exceptions decline that
 * input alone. Matching endpoints still cannot certify an atomic snapshot or
 * exclude ABA.
 *
 * One current byte read supplies raw-host and compiler-text hashes in each
 * phase. Failed reads retain native kind fallbacks; optional tree and listing
 * observations keep their original owners and are captured in both phases.
 * Requested native codecs share that phase's raw byte read and separately
 * observe their own entry/listing/physical-target facts. Unsupported or failed
 * native observations decline that path; equality still cannot exclude ABA.
 *
 * @evidence contracts/common.md#principled-implementation Each returned input has equal before/after facts from independent identity contexts and actual reads. Sharing directory resolution within a phase never supplies the second phase or a later batch; failed captures remain undefined independently of siblings.
 * @evidence contracts/common.md#clear-and-simple-design Both phases call the same collector. The second compares each result with its first observation, including a failed capture in either phase.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No lifetime or historical identity memo enters this API. Both phases run for every selected spelling and compare complete facts, including identity and realpath; equality does not invent atomicity or exclude unobserved changes.
 * @evidence contracts/common.md#meaningful-documentation Native prose defines phase ownership, shared byte provenance, rejection and the remaining temporal limitation.
 * @evidence contracts/portability.md#os-neutral-implementation The coherent supplied filesystem provides native case, path, read, kind and listing capabilities. Each phase re-establishes aliases and case policy; no platform label supplies authority, and raw host bytes remain distinct from compiler-decoded text.
 * @evidence contracts/performance.md#efficient-algorithms Two passes visit N unique spellings and read each path at most once per phase. One map retains the first observations and compares each second result directly, without sorted JSON copies. Native ancestor work, hashing, listings and trees still scale with the inputs observed.
 * @evidence contracts/performance.md#reuse-equivalent-work Phase-local identity contexts reuse the same native namespace observation for related paths, and one actual byte observation supplies its two codecs. A new context and new reads are mandatory in the second phase and every later invocation.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the returned map. Each phase releases its identity context after the pass.
 */
export function captureWatchInputBaselines(
  files: Iterable<string>,
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
  options: {
    tree?: boolean;
    accessibleEntries?: boolean;
    nativePredicates?: readonly (keyof NonNullable<
      TtscWatchInputBaseline["nativePredicates"]
    >)[];
    /** Project whose plugin cache records prove a plugin tree (#1725). */
    projectRoot?: string;
  } = {},
): Map<string, TtscWatchInputBaseline | undefined> {
  const selected = new Set(files);
  const observations = new Map<string, TtscWatchInputBaseline | undefined>();
  for (const first of [true, false]) {
    const identities = createHostPathIdentityContext(filesystem);
    for (const file of selected) {
      try {
        const current = capture(file, filesystem, identities, options);
        if (first) observations.set(file, current);
        else if (!isDeepStrictEqual(observations.get(file), current))
          observations.set(file, undefined);
      } catch {
        observations.set(file, undefined);
      }
    }
  }
  return observations;
}

/**
 * One endpoint for callers comparing two complete project observations. A walk
 * can supply the bytes it just read. Only codec facts survive the callback, so
 * a project observation never retains a second source tree. Create a fresh
 * observation for the other endpoint before comparing them.
 *
 * @evidence contracts/common.md#principled-implementation Baseline facts come from the selected filesystem and the exact bytes read by the walk. Candidates require a successful file stat.
 * @evidence contracts/common.md#clear-and-simple-design The phase owns one identity context and delegates broad input codecs to capture.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable discovery candidate remains negative. The caller compares independent endpoints for stability.
 * @evidence contracts/common.md#meaningful-documentation The prose explains the walk buffer lifetime and the second endpoint.
 * @evidence contracts/portability.md#os-neutral-implementation File predicates and path identity use the same filesystem and its case rules.
 * @evidence contracts/performance.md#efficient-algorithms Each candidate needs one stat and identity lookup. Baselines hash the bytes and collect requested predicates including listings or plugin trees.
 * @evidence contracts/performance.md#reuse-equivalent-work Walk bytes replace a second file read and the endpoint shares path and case observations.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller drops the context and its path maps after each endpoint. Capture borrows source bytes only during the call.
 */
export function createWatchInputObservation(
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
) {
  const identities = createHostPathIdentityContext(filesystem);
  return {
    identities,
    filesystem,
    baseline(
      file: string,
      options: Parameters<typeof capture>[3],
      bytes?: Buffer,
    ) {
      return capture(file, filesystem, identities, options, bytes);
    },
    candidate(file: string) {
      let fileExists = false;
      try {
        fileExists = filesystem.stat(file).isFile();
      } catch {
        // Discovery requires positive evidence for a candidate file.
      }
      return { fileExists, identity: pathIdentityKey(file, identities) };
    },
  };
}

/** Capture one path's codec facts from this phase's fresh namespace view. */
function capture(
  file: string,
  filesystem: TtscTransformFilesystemOperations,
  identities: FilesystemPathIdentityContext,
  options: {
    tree?: boolean;
    accessibleEntries?: boolean;
    nativePredicates?: readonly (keyof NonNullable<
      TtscWatchInputBaseline["nativePredicates"]
    >)[];
    /** Project whose plugin cache records prove a plugin tree (#1725). */
    projectRoot?: string;
  },
  supplied?: Buffer,
): TtscWatchInputBaseline {
  const stat = compilerStatKind(file, filesystem);
  let bytes: Buffer | undefined;
  let readError: unknown;
  try {
    bytes = supplied ?? filesystem.readFile(file);
  } catch (error) {
    readError = error;
    // Failed reads keep their explicit codec fallbacks.
  }
  let graphReadHash: string | null = null;
  let hostHash: string;
  if (bytes === undefined) {
    hostHash =
      compilerStatKind(file, filesystem) === "directory"
        ? InputStateHash.directory
        : MISSING_INPUT_STATE;
  } else if (stat === "directory")
    hostHash = InputStateHash.file(hashText(bytes));
  else {
    const hashes = compilerInputHashes(bytes);
    hostHash = InputStateHash.file(hashes.raw);
    graphReadHash = hashes.text;
  }
  const nativePredicates: NonNullable<
    TtscWatchInputBaseline["nativePredicates"]
  > = {};
  for (const kind of new Set(options.nativePredicates ?? [])) {
    const observed = nativeInputPredicateState(file, kind, filesystem, {
      readFile() {
        if (bytes === undefined) throw readError;
        return bytes;
      },
    });
    if (observed === undefined) {
      throw new Error("Unable to observe a requested native input predicate.");
    }
    nativePredicates[kind] = observed;
  }
  let accessibleEntries: TtscWatchInputBaseline["accessibleEntries"];
  if (options.accessibleEntries === true) {
    const directoryLinks: string[] = [];
    const listed = listCompilerEntries(file, filesystem, directoryLinks);
    accessibleEntries =
      listed === undefined
        ? { directories: [], files: [] }
        : { ...listed, directoryLinks };
  }
  return {
    ...(Object.keys(nativePredicates).length === 0 ? {} : { nativePredicates }),
    ...(accessibleEntries === undefined ? {} : { accessibleEntries }),
    directoryExists: stat === "directory",
    fileExists: stat === "file",
    graphHash:
      graphReadHash !== null
        ? InputStateHash.file(graphReadHash)
        : stat === "directory"
          ? InputStateHash.directory
          : MISSING_INPUT_STATE,
    graphReadHash,
    hostHash,
    identity: pathIdentityKey(file, identities),
    realpath: compilerInputRealpathObservation(file, filesystem),
    stat,
    ...(options.tree === true
      ? {
          tree: pluginSourceState(
            file,
            undefined,
            options.projectRoot,
            filesystem,
          ),
        }
      : {}),
  };
}
