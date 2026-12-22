import fs from "node:fs";
import path from "node:path";

import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";
import { watchInputEvidenceMatchesDisk } from "../transform/watch/watchInputEvidenceMatchesDisk";
import type { TtscProjectRecord } from "./TtscProjectRecord";
import { differingWatchInputs } from "./differingWatchInputs";
import { projectRecordDigest } from "./projectRecordDigest";
import { projectSignals } from "./projectSignals";

/**
 * The modules that a bundler's persistent cache holds from the state a record
 * states, while a delivery is about to write another state over it.
 *
 * A build start compares the disk with the record. Once the record states the
 * newer state, that proof finds nothing moved, and a module cached from the
 * older one would be served forever (samchon/ttsc#2669). This happens when
 * another tool of the same root compiled in between, or when an input changed
 * after the proof of the build that writes. So the modules hear of the change
 * before the evidence of it is gone.
 *
 * A module that belongs to the running build can be told as well. Its host then
 * runs it once more in the next build, which costs time and serves nothing
 * stale.
 *
 * @evidence contracts/common.md#principled-implementation The older state is compared where it is overwritten, the one moment at which both states are known, whichever tool writes.
 * @evidence contracts/common.md#clear-and-simple-design Four operations: a build start told all modules, a delivery ends that, and a writer keeps what cached modules depend on and tells those the difference reaches.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Whatever the newer generation cannot answer for, an unreadable record, a vanished input or a file that left the global scope, reaches every module.
 * @evidence contracts/common.md#meaningful-documentation The prose names the two sequences that lose the evidence and what an unneeded signal costs.
 * @evidence contracts/portability.md#os-neutral-implementation Records and signals keep native paths; comparison uses recorded states instead of file times.
 * @evidence contracts/performance.md#efficient-algorithms A write compares two records' inputs once. Only a difference that no start told lists the signals, named by the record's inputs, and moves those it reaches.
 * @evidence contracts/performance.md#reuse-equivalent-work A start that told every module spares its first writer the comparison and the listing.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One digest per record remains from a start's proof until the record's next delivery.
 */
export namespace restoredModules {
  /**
   * Remember that a build start told every module of a record's project, which
   * holds while the record keeps its present bytes and delivers nothing.
   *
   * @evidence contracts/common.md#principled-implementation The bytes identify the state all modules were told to leave, so another process's write ends the exemption.
   * @evidence contracts/common.md#clear-and-simple-design One digest under the record's path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A record that cannot be read is not remembered, and its writer tells the modules again.
   * @evidence contracts/common.md#meaningful-documentation The summary states how long the fact holds.
   * @evidence contracts/portability.md#os-neutral-implementation One native read by the resolved path.
   * @evidence contracts/performance.md#efficient-algorithms One read and digest, only for a project that moved.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each start tells the modules anew.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A later start replaces the digest and a delivery drops it.
   */
  export function toldAll(record: string): void {
    const key = path.resolve(record);
    TOLD.delete(key);
    try {
      TOLD.set(key, projectRecordDigest(fs.readFileSync(key)));
    } catch {
      // The writer compares.
    }
  }

  /**
   * A module was delivered, so a cache can hold it from the present state.
   *
   * @evidence contracts/common.md#principled-implementation After a delivery the start's signal no longer precedes every cached module.
   * @evidence contracts/common.md#clear-and-simple-design One removal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every delivery counts, also one that wrote nothing.
   * @evidence contracts/common.md#meaningful-documentation The summary gives the reason the exemption ends.
   * @evidence contracts/portability.md#os-neutral-implementation The key is the resolved native path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One map removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources It releases what {@link toldAll} kept.
   */
  export function delivered(record: string): void {
    TOLD.delete(path.resolve(record));
  }

  /**
   * Keep in `next` the configs that only routed modules of the `previous`
   * record, as far as they still hold. The cached modules they routed depend on
   * them, although the present build has not delivered any of those.
   *
   * @evidence contracts/common.md#principled-implementation A routing config leaves the record only when it changed, which tells every module, so no cached module loses a dependency.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the older record's routing configs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Each kept state is compared with the disk, never assumed.
   * @evidence contracts/common.md#meaningful-documentation The summary states which configs stay and for whom.
   * @evidence contracts/portability.md#os-neutral-implementation The recorded state is compared the way a build start compares it.
   * @evidence contracts/performance.md#efficient-algorithms One comparison per routing config that the newer generation does not name.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record is written once per state.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A deleted config no longer holds and leaves the record.
   */
  export function inherit(
    previous: TtscProjectRecord | undefined,
    next: TtscProjectRecord,
  ): TtscProjectRecord {
    const kept = (previous?.routed ?? []).filter((file) => {
      const evidence = previous!.inputs[file];
      return (
        evidence !== undefined &&
        next.inputs[file] === undefined &&
        watchInputEvidenceMatchesDisk(file, evidence, undefined, next.root)
      );
    });
    return kept.length === 0
      ? next
      : {
          ...next,
          inputs: {
            ...next.inputs,
            ...Object.fromEntries(
              kept.map((file) => [file, previous!.inputs[file]!]),
            ),
          },
          routed: [...(next.routed ?? []), ...kept].sort(),
        };
  }

  /**
   * Move the signals of the modules that differ between the `previous` record,
   * the one on disk, and `next`, which the caller writes afterwards. The signal
   * of a module that vanished in between is removed.
   *
   * @param affected The matcher of the generation `next` states. It suffices
   *   for imports without the older one: where an import path to a changed file
   *   ended, the file that ended it changed too and is still reached. A global
   *   has no such path, so a changed file that stopped declaring globals
   *   reaches every module (`TtscProjectRecord.globals`).
   * @throws When a signal cannot be moved. The older record must then stay, so
   *   that the next build start finds the project moved.
   * @evidence contracts/common.md#principled-implementation Signals move before the record, so a process that dies in between leaves a project the next start proves moved.
   * @evidence contracts/common.md#clear-and-simple-design Drop what vanished, find the difference, list the signals and move those it reaches.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed move reaches the caller, and a matcher that throws reaches the module.
   * @evidence contracts/common.md#meaningful-documentation The tags say why one matcher suffices and what a failure requires.
   * @evidence contracts/portability.md#os-neutral-implementation Signals are native files moved in place, and no time is compared.
   * @evidence contracts/performance.md#efficient-algorithms Two records are compared in memory. Only a difference that no start told costs a listing, and the matcher answers all modules after one pass over its graph.
   * @evidence contracts/performance.md#reuse-equivalent-work Equal states and states a start told of list and move nothing (samchon/ttsc#2852).
   * @evidence contracts/performance.md#bound-retention-and-release-resources The signals of vanished modules leave the disk, one lookup for each input that left the record. The lists are local to the call.
   */
  export function tell(
    record: string,
    previous: TtscProjectRecord | undefined,
    next: TtscProjectRecord,
    affected: TtscProjectRegistration["affected"],
  ): void {
    // The older record names a module that is gone, so its signal needs no
    // listing.
    for (const [file, evidence] of Object.entries(previous?.inputs ?? {}))
      if (
        evidence.missing === false &&
        next.inputs[file]?.missing !== false &&
        !fs.existsSync(file)
      )
        projectSignals.discard(projectSignals.ofModule(record, file));
    if (stillTold(record)) return;
    const changed = difference(previous, next);
    if (changed?.size === 0) return;
    const signals = new Map<string, string | undefined>();
    projectSignals.list(record, signals, () =>
      Object.entries(next.inputs)
        .filter(([, evidence]) => evidence.missing === false)
        .map(([file]) => file),
    );
    for (const [signal, module] of signals)
      if (
        changed === undefined ||
        affected === undefined ||
        module === undefined ||
        reaches(affected, module, changed)
      )
        projectSignals.move(signal, next.privateStorage === true);
  }
}

/** The digest of each record whose modules a build start told, by path. */
const TOLD = new Map<string, string>();

function stillTold(record: string): boolean {
  const key = path.resolve(record);
  const digest = TOLD.get(key);
  if (digest === undefined) return false;
  try {
    return projectRecordDigest(fs.readFileSync(key)) === digest;
  } catch {
    return false;
  }
}

/** The inputs that differ, or nothing when the newer state cannot name all. */
function difference(
  previous: TtscProjectRecord | undefined,
  next: TtscProjectRecord,
): ReadonlySet<string> | undefined {
  if (previous === undefined || scope(previous) !== scope(next))
    return undefined;
  const { files } = differingWatchInputs(inputsOf(previous), inputsOf(next));
  // No module delivered before was routed by a config the older record lacks.
  for (const file of next.routed ?? [])
    if (previous.inputs[file] === undefined) files.delete(path.resolve(file));
  if (files.size === 0) return files;
  // No module names an import for a global, so the newer graph cannot say whom
  // a file reached that declares none any more.
  if (previous.globals === undefined) return undefined;
  const ended = new Set(previous.globals.map((file) => path.resolve(file)));
  for (const file of next.globals ?? []) ended.delete(path.resolve(file));
  const present = new Set(
    Object.keys(next.inputs).map((file) => path.resolve(file)),
  );
  return [...files].every((file) => present.has(file) && !ended.has(file))
    ? files
    : undefined;
}

/** What a compile depends on beside its input files, as comparable text. */
function scope(record: TtscProjectRecord): string {
  return JSON.stringify(
    [
      record.root,
      record.tsconfig,
      record.compilerArguments,
      record.environmentInputs,
      record.membership?.policy,
      record.recoveryTree,
      record.workspaceReplayRequired,
    ],
    (_key, value: unknown) =>
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.entries(value)
            .filter(([, member]) => member !== undefined)
            .sort(([left], [right]) => (left < right ? -1 : 1))
        : value,
  );
}

function inputsOf(
  record: TtscProjectRecord,
): Parameters<typeof differingWatchInputs>[0] {
  return Object.entries(record.inputs).map(([file, evidence]) => ({
    evidence,
    file,
  }));
}

/** A matcher that cannot answer reaches the module. */
function reaches(
  affected: NonNullable<TtscProjectRegistration["affected"]>,
  module: string,
  changed: ReadonlySet<string>,
): boolean {
  try {
    return affected(module, changed);
  } catch {
    return true;
  }
}
