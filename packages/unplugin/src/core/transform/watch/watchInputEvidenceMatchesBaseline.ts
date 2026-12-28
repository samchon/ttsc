import path from "node:path";

import { normalizeGraphInputObservation } from "../envelope/normalizeGraphInputObservation";
import { createWatchPathIdentityContext } from "../filesystem/createWatchPathIdentityContext";
import { sameHostInputRealpath } from "../inputs/sameHostInputRealpath";
import type { TtscWatchInputBaseline } from "./TtscWatchInputBaseline";
import type { TtscWatchInputEvidence } from "./TtscWatchInputEvidence";
import type { TtscWatchInputKeyBaseline } from "./TtscWatchInputKeyBaseline";
import { isWatchInputKeyBaseline } from "./isWatchInputKeyBaseline";

/**
 * Compare generation evidence with the main process's exact key baseline.
 *
 * A codec matches only the facts the baseline actually captured. Native,
 * listing and plugin-tree observations require their optional payloads. A
 * matching identity without a supported predicate proves nothing. Root
 * membership is a separate project walk and cannot match one path's baseline.
 *
 * @evidence contracts/common.md#principled-implementation Identity and every recorded codec fact must agree with a validated baseline; native predicates additionally require a supported version, stable producer identity, matching raw digest and physical target. Narrow discovery facts and absent optional native/listing/tree payloads cannot establish broader observations.
 * @evidence contracts/common.md#clear-and-simple-design Codec branches reuse the baseline guard, graph observation parser and native realpath comparator.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown state and unsupported membership fail comparison, while older baselines without a listing cannot silently validate a newly recorded listing predicate.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain optional observation coverage and membership limits, with separated tags following documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation Realpaths compare through actual native identity capabilities; listing names remain observed compiler values rather than case-folded OS assumptions.
 * @evidence contracts/performance.md#efficient-algorithms Baseline validation checks key text and encoded listing names. Predicate normalization copies the supplied lists once and equality visits each name at most once. Only physical-target comparisons need an identity context.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The baseline is already captured by its key owner; this comparison stores no reusable verdict independent of that baseline's temporal validity.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The comparison retains no cache or native handle; its identity context and ordered entry comparison are call-local.
 */
export function watchInputEvidenceMatchesBaseline(
  evidence: TtscWatchInputEvidence,
  baseline: TtscWatchInputKeyBaseline,
): boolean {
  if (
    typeof evidence !== "object" ||
    evidence === null ||
    typeof evidence.missing !== "boolean" ||
    (evidence.unavailable !== undefined &&
      evidence.unavailable !== "missing" &&
      evidence.unavailable !== "not-file") ||
    typeof evidence.state !== "object" ||
    evidence.state === null ||
    !isWatchInputKeyBaseline(baseline) ||
    evidence.identity !== baseline.identity ||
    evidence.workspace !== undefined
  ) {
    return false;
  }
  const broad = broadWatchInputBaseline(baseline);
  if (evidence.state.codec === "host") {
    return broad !== undefined && evidence.state.hash === broad.hostHash;
  }
  if (evidence.state.codec === "graph") {
    return (
      broad !== undefined &&
      evidence.state.hash === broad.graphHash &&
      (evidence.state.realpath === null ||
        (typeof evidence.state.realpath === "string" &&
          path.isAbsolute(evidence.state.realpath))) &&
      sameHostInputRealpath(
        evidence.state.realpath,
        broad.realpath.ok ? broad.realpath.path : null,
        createWatchPathIdentityContext(),
      )
    );
  }
  // A tree can be unrequested (undefined) or unreadable (null).
  if (evidence.state.codec === "tree") {
    return (
      typeof evidence.state.digest === "string" &&
      broad?.tree === evidence.state.digest
    );
  }
  if (evidence.state.codec !== "predicates") return false;
  const observation = normalizeGraphInputObservation(
    evidence.state.observation,
  );
  if (observation === undefined) return false;
  let identities: ReturnType<typeof createWatchPathIdentityContext> | undefined;
  for (const predicate of observation.nativePredicates ?? []) {
    const current = broad?.nativePredicates?.[predicate.kind];
    if (
      !predicate.identityStable ||
      current === undefined ||
      predicate.digest !== current.digest ||
      !sameHostInputRealpath(
        predicate.realpath,
        current.realpath,
        (identities ??= createWatchPathIdentityContext()),
      )
    ) {
      return false;
    }
  }
  if (
    observation.accessibleEntries !== undefined &&
    (broad?.accessibleEntries === undefined ||
      !sameEntryNames(
        observation.accessibleEntries.directories,
        broad.accessibleEntries.directories,
      ) ||
      !sameEntryNames(
        observation.accessibleEntries.files,
        broad.accessibleEntries.files,
      ))
  ) {
    return false;
  }
  if (
    observation.directoryLinks !== undefined &&
    (broad?.accessibleEntries?.directoryLinks === undefined ||
      !sameEntryNames(
        observation.directoryLinks,
        broad.accessibleEntries.directoryLinks,
      ))
  )
    return false;
  if (
    observation.fileExists !== undefined &&
    observation.fileExists !== baseline.fileExists
  ) {
    return false;
  }
  if (
    observation.directoryExists !== undefined &&
    (broad === undefined ||
      observation.directoryExists !== broad.directoryExists)
  ) {
    return false;
  }
  if (
    observation.stat !== undefined &&
    (broad === undefined || observation.stat !== broad.stat)
  ) {
    return false;
  }
  if (
    observation.readFile !== undefined &&
    (broad === undefined ||
      (observation.readFile.ok &&
        observation.readFile.hash !== broad.graphReadHash) ||
      (!observation.readFile.ok && broad.graphReadHash !== null))
  ) {
    return false;
  }
  if (observation.realpath !== undefined) {
    if (broad === undefined) {
      return false;
    }
    if (observation.realpath.ok !== broad.realpath.ok) {
      return false;
    }
    if (
      observation.realpath.ok &&
      broad.realpath.ok &&
      !sameHostInputRealpath(
        observation.realpath.path,
        broad.realpath.path,
        identities ?? createWatchPathIdentityContext(),
      )
    ) {
      return false;
    }
  }
  return true;
}

/** Return a broad baseline after the complete entry has been validated. */
function broadWatchInputBaseline(
  baseline: TtscWatchInputKeyBaseline,
): TtscWatchInputBaseline | undefined {
  return "directoryExists" in baseline ? baseline : undefined;
}

/** Compare ordered entry values without allocating serialized copies. */
function sameEntryNames(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; ++index) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}
