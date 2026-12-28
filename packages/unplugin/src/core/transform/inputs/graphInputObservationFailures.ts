import type { ITtscCompilerTransformation } from "ttsc";
import {
  listCompilerEntries,
  packageManifestProjectionHolds,
} from "ttsc/internal/compiler-input";
import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import type { GRAPH_INPUT_OBSERVATION_FAILURE_KINDS } from "./GRAPH_INPUT_OBSERVATION_FAILURE_KINDS";
import type { TtscProvenReadHash } from "./TtscProvenReadHash";
import { compilerInputRealpathObservation } from "./compilerInputRealpathObservation";
import { compilerStatKind } from "./compilerStatKind";
import { graphInputReadProof } from "./graphInputReadProof";
import { nativeInputPredicateMatches } from "./nativeInputPredicateMatches";
import { sameHostInputRealpath } from "./sameHostInputRealpath";

/**
 * Replay the predicates recorded for one compiler-input spelling and collect
 * every mismatch. Only recorded predicates are observed; one following stat is
 * shared by kind, existence and read checks. Directory listings preserve sorted
 * compiler entry names, while realpaths compare through filesystem identity. A
 * read that carries a manifest projection also holds when the text changed but
 * still projects to it, since the compiler read only those members.
 *
 * @evidence contracts/common.md#principled-implementation Each present predicate compares its recorded result with compiler-compatible replay, preserving read failure, native kind, listing order and realpath identity as separate observations.
 * @evidence contracts/common.md#clear-and-simple-design The collector owns mismatch names and delegates stat, text normalization and physical equivalence to their single-purpose observers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unrecorded predicates are not invented, and read or resolution failure is compared against recorded failure instead of replaced by a convenient cache match.
 * @evidence contracts/common.md#meaningful-documentation Native prose states full collection, absent-predicate behavior and shared observations, with separated acknowledgment tags following documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation OS-neutral replay uses the supplied filesystem and identity context; accessible-entry joining selects that view's path dialect and realpath equality follows actual case capabilities.
 * @evidence contracts/performance.md#efficient-algorithms One kind stat serves existence, kind and read checks; native listing/link/identity operations retain their path costs. Selected listings encode name bytes, sort E names by compared UTF-8 prefixes and serialize current/recorded names for equality; text decoding/hashing scans B read bytes. Temporary storage follows listing names/encodings/serialized text, read buffers and supplied identity observations; the returned failure list has the six compiler predicate names plus one name per supplied native predicate. Absent listing/read predicates perform neither operation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This collects one current replay; the generation owner decides whether an earlier replay remains valid across requests.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Entry arrays and failure names are observation-local, with no persistent cache, descriptor or running task owned by the collector.
 */
export function graphInputObservationFailures(
  file: string,
  observation: ITtscCompilerTransformation.IInputObservation,
  filesystem: TtscTransformFilesystemOperations,
  identities: FilesystemPathIdentityContext,
  /**
   * A hash another read proved for the file's current bytes. One that lends and
   * equals the compiler's holds the read without reading the file again
   * (samchon/ttsc#2163); a read still made must agree with it.
   */
  proven?: TtscProvenReadHash,
): (typeof GRAPH_INPUT_OBSERVATION_FAILURE_KINDS)[number][] {
  const failures: (typeof GRAPH_INPUT_OBSERVATION_FAILURE_KINDS)[number][] = [];
  for (const predicate of observation.nativePredicates ?? []) {
    if (!nativeInputPredicateMatches(file, predicate, filesystem, identities)) {
      failures.push(`native-${predicate.kind}-changed`);
    }
  }
  if (
    observation.accessibleEntries !== undefined ||
    observation.directoryLinks !== undefined
  ) {
    const links = observation.directoryLinks === undefined ? undefined : [];
    const current = listCompilerEntries(file, filesystem, links);
    if (
      (observation.accessibleEntries !== undefined &&
        JSON.stringify(current ?? { directories: [], files: [] }) !==
          JSON.stringify(observation.accessibleEntries)) ||
      (observation.directoryLinks !== undefined &&
        (current === undefined ||
          JSON.stringify(links) !== JSON.stringify(observation.directoryLinks)))
    ) {
      failures.push("accessible-entries-changed");
    }
  }
  const kind =
    observation.fileExists !== undefined ||
    observation.directoryExists !== undefined ||
    observation.stat !== undefined ||
    observation.readFile !== undefined
      ? compilerStatKind(file, filesystem)
      : undefined;
  if (
    observation.fileExists !== undefined &&
    (kind === "file") !== observation.fileExists
  ) {
    failures.push("file-exists-changed");
  }
  if (
    observation.directoryExists !== undefined &&
    (kind === "directory") !== observation.directoryExists
  ) {
    failures.push("directory-exists-changed");
  }
  if (observation.stat !== undefined && kind !== observation.stat) {
    failures.push("stat-changed");
  }
  if (observation.readFile !== undefined) {
    const read = observation.readFile;
    const replay = graphInputReadProof(
      file,
      filesystem,
      read.ok ? read.hash : null,
      proven,
      kind,
    );
    const currentHash = replay.hash;
    if (
      replay.contradicted ||
      (read.ok &&
        currentHash !== read.hash &&
        // A manifest the compiler read as package metadata holds while the
        // members its decoder reads do.
        (currentHash === null ||
          read.manifestProjection === undefined ||
          !manifestProjectionHolds(
            file,
            read.manifestProjection,
            filesystem,
          ))) ||
      (!read.ok && currentHash !== null)
    ) {
      failures.push("read-file-changed");
    }
  }
  if (observation.realpath !== undefined) {
    const currentRealpath = compilerInputRealpathObservation(file, filesystem);
    if (
      observation.realpath.ok !== currentRealpath.ok ||
      (observation.realpath.ok &&
        currentRealpath.ok &&
        !sameHostInputRealpath(
          observation.realpath.path,
          currentRealpath.path,
          identities,
          filesystem,
        ))
    ) {
      failures.push("realpath-changed");
    }
  }
  return failures;
}

/** Whether the manifest's current bytes project as the compiler's read did. */
function manifestProjectionHolds(
  file: string,
  projection: string,
  filesystem: TtscTransformFilesystemOperations,
): boolean {
  try {
    return packageManifestProjectionHolds(
      filesystem.readFile(file),
      projection,
    );
  } catch {
    return false;
  }
}
