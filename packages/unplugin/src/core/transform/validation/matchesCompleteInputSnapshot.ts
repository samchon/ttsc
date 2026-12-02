import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import type { TtscGenerationProof } from "./TtscGenerationProof";
import { matchesCachedExternalInputs } from "./matchesCachedExternalInputs";
import { matchesExternalInputRealpaths } from "./matchesExternalInputRealpaths";
import { matchesProjectWalkSnapshot } from "./matchesProjectWalkSnapshot";
import { matchesUniversalHostInputEntries } from "./matchesUniversalHostInputEntries";
import { matchesUniversalHostInputProbes } from "./matchesUniversalHostInputProbes";
import { matchesUniversalHostInputTrees } from "./matchesUniversalHostInputTrees";
import { nativeInputPredicatesHold } from "./nativeInputPredicatesHold";
import { trackerProvesInputUnchanged } from "./trackerProvesInputUnchanged";

/**
 * Prove one generation against its entire recorded snapshot. A verified Vite
 * delivery can keep exact external-input proof from its healthy host tracker
 * while it checks the rest of the snapshot directly.
 *
 * This is the fallback for a graph-free envelope and for a generation whose
 * watchers could not be opened or have since failed: losing the notification
 * proof must cost the narrow path, not the cache. The walk re-proves membership
 * directly — the recorded directory signatures plus the recorded file-key
 * universe — so a created, deleted, or renamed input still invalidates without
 * any watcher.
 *
 * The delivered module is compared from disk like every other input: the
 * compile read it from disk, so a delivered text that differs is not the file's
 * state (samchon/ttsc#1394). The delivery caller refreshes the generation's
 * native clock reference before this operation; this validator does not mint a
 * reference itself.
 *
 * Deliveries that joined one watcher drain round share one successful snapshot
 * that was read throughout; native config predicates and plugin trees are
 * proven by each delivery (samchon/ttsc#1967). A delivery that finds a
 * tracker's authority lost reads everything itself: its success restores that
 * authority, and another member's reads can precede the gap whose changes
 * nothing heard.
 *
 * @evidence contracts/common.md#principled-implementation Universal authority, project membership, and external content and targets must all be proven before adoption. A grouped delivery accepts exact external watch coverage only after checking current tracker health and directory location.
 * @evidence contracts/common.md#clear-and-simple-design One complete-proof boundary composes domain validators and adopts aggregate project/external witnesses after combined success, while universal entry qualification stays with its owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed notifications neither prove unchanged state nor force recompilation when direct recorded-state validation can establish the same generation.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain lost-notification fallback, membership authority, disk-source comparison and the reason signatures are re-earned.
 * @evidence contracts/portability.md#os-neutral-implementation The recorded compiler membership policy and identity context qualify the native walk and lexical alias targets rather than assumed OS case rules.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Current directory observations are replaced; earned signatures merge into generation records, which may retain older entries rather than deleting every unearned witness. Storage follows that generation's directory/input spelling population and lazy identity/selection indexes, without an independent historical snapshot collection or new watcher handle here.
 * @evidence contracts/performance.md#efficient-algorithms Every admission first replays all generation-owned typed config predicates; this mandatory cost includes native queries, file bytes or directory membership independently of watcher/epoch qualification.
 *   Tree environments and universal entries/probes precede a native membership
 *   walk. Declared keys avoid irrelevant byte hashes but do not skip directory
 *   enumeration. The external scans check exact watch coverage before direct
 *   metadata, content, and identity work. Costs follow the native paths,
 *   adopted signatures, and any remaining bytes or listings. Early rejection
 *   skips subsequent domains.
 * @evidence contracts/performance.md#reuse-equivalent-work Typed config predicates remain mandatory on every delivery. An exact-generation synchronous transaction may share their current replay across nested validators, but no pass or notification shortcut authorizes a later delivery to skip them.  Qualified separable signatures avoid repeated content reads under the caller's refreshed clock. Successful aggregate proof adopts earned project/external signatures and clears unverified flags; it neither clears recorded changes/failed flags nor makes later quiet notifications sufficient without their other admission conditions. Members of one drain round reuse one successful snapshot; a failure is not recorded.
 */
export function matchesCompleteInputSnapshot(
  /**
   * Generation with a complete capture baseline and caller-refreshed clock
   * proof.
   */
  cached: TtscCachedProjectTransform,
  proof?: TtscGenerationProof.Transaction,
): boolean {
  if (!nativeInputPredicatesHold(cached, proof)) return false;
  if (
    cached.projectSnapshotComplete !== true ||
    cached.projectDirectories === undefined
  ) {
    return false;
  }
  // Universal descriptor/config inputs carry a physical-identity proof that no
  // content comparison can replace: retargeting a symlinked input to a
  // byte-identical file selects a different file, and its own transitive
  // requires with it. Only the graph half of the out-of-walk snapshot records
  // realpaths, so without this the fallback would quietly hold a lower standard
  // than the narrow path it stands in for. A plugin's source is proven by its
  // state here too, since no walk reads it (samchon/ttsc#1487).
  const hostValidation = cached.hostInputValidation;
  const gap = [
    cached.projectMutationTracker,
    cached.hostInputMutationTracker,
    cached.candidateMutationTracker,
  ].some((tracker) => tracker?.unverified === true);
  const reading =
    gap && proof !== undefined ? { ...proof, frontier: undefined } : proof;
  if (
    hostValidation === undefined ||
    !matchesUniversalHostInputTrees(cached, hostValidation, proof) ||
    !matchesUniversalHostInputEntries(cached, hostValidation, reading) ||
    !matchesUniversalHostInputProbes(cached, hostValidation, reading)
  ) {
    return false;
  }
  // Another member of this delivery's drain round read the rest after the
  // round ended, which postdates this delivery's start.
  if (reading?.frontier?.snapshot === true) return true;
  const current = matchesProjectWalkSnapshot(cached);
  if (current === undefined) return false;
  // Re-hash the out-of-walk inputs the compiler reported for this generation
  // over exactly the recorded key universe, so an edit to a `node_modules`
  // declaration or a monorepo sibling source invalidates the entry even in a
  // host that never clears the cache between builds. A new out-of-walk input
  // cannot appear without some recorded input changing first: a new reference
  // edge requires editing an in-walk source, and a new global or config file
  // requires a tsconfig or package manifest change, both of which the project
  // walk above already detects.
  // A loss of project or candidate coverage can require the full comparison
  // while the independently drained host tracker still proves exact inputs.
  let heard = false;
  const provenExternal =
    proof?.cached === cached &&
    proof.groupedWatchInputs === true &&
    proof.locations !== undefined
      ? (file: string) => {
          const proven = trackerProvesInputUnchanged(
            cached.hostInputMutationTracker,
            file,
          );
          heard ||= proven;
          return proven;
        }
      : undefined;
  const externalCurrent = matchesCachedExternalInputs(
    cached,
    provenExternal,
    reading?.frontier?.locations,
  );
  if (
    !externalCurrent.matches ||
    !matchesExternalInputRealpaths(cached, provenExternal)
  ) {
    return false;
  }
  adoptProvenSignatures(cached, {
    external: externalCurrent.signatures,
    project: current.provenSignatures,
  });
  // Adopt current directory witnesses, including newly observed directories
  // with no current program input. This assignment updates snapshot storage;
  // it does not register or replace a native watcher (samchon/ttsc#1419).
  cached.projectDirectories = current.projectDirectories;
  // Recorded inputs were proven by replay or qualified metadata, closing the
  // current notification gap. Failed flags and recorded changes remain for
  // later notification admission to judge (samchon/ttsc#1425).
  for (const tracker of [
    cached.projectMutationTracker,
    cached.hostInputMutationTracker,
    cached.candidateMutationTracker,
  ]) {
    if (tracker !== undefined) tracker.unverified = false;
  }
  // A tracker's silence says nothing for another member of the round.
  if (proof?.frontier !== undefined && !heard) proof.frontier.snapshot = true;
  return true;
}

/**
 * Adopt the signatures captured while this walk proved every recorded input
 * still carries its recorded content.
 *
 * Without this, a metadata-only change — a touch, or a rewrite of identical
 * bytes — costs a re-read on every later delivery for the rest of the
 * generation's life, because the recorded signature can never match again. The
 * narrow path self-heals through `matchesProvenInput`; this is the same refresh
 * for the path that proves the whole snapshot at once.
 *
 * The delivered file is no exception: its recorded hash is the disk's, like
 * every other input's, since the compile read it from disk
 * (samchon/ttsc#1394).
 */
function adoptProvenSignatures(
  cached: TtscCachedProjectTransform,
  proven: {
    external: Record<string, string>;
    project: Record<string, string>;
  },
): void {
  const projectSignatures = (cached.inputSignatures ??= {});
  for (const [key, signature] of Object.entries(proven.project)) {
    projectSignatures[key] = signature;
  }
  const externalSignatures = (cached.externalInputSignatures ??= {});
  for (const [spelling, signature] of Object.entries(proven.external)) {
    externalSignatures[spelling] = signature;
  }
}
