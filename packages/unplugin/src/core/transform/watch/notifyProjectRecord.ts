import fs from "node:fs";
import { EnvironmentInputDigests } from "ttsc/internal/compiler-input";

import { MANAGED_PROJECT_RECORDS } from "../../bridge/MANAGED_PROJECT_RECORDS";
import { PROJECT_BATCH_MATCHERS } from "../../bridge/PROJECT_BATCH_MATCHERS";
import type { TtscProjectRecord } from "../../bridge/TtscProjectRecord";
import { membershipRecordDigest } from "../../bridge/membershipRecordDigest";
import { privateProjectRecordAvailable } from "../../bridge/privateProjectRecordAvailable";
import { projectRecordFile } from "../../bridge/projectRecordFile";
import { projectRecordRefusal } from "../../bridge/projectRecordRefusal";
import { readProjectRecordFile } from "../../bridge/readProjectRecordFile";
import { restoredModules } from "../../bridge/restoredModules";
import { warnUnwritableProjectRecord } from "../../bridge/warnUnwritableProjectRecord";
import { writeProjectRecordFile } from "../../bridge/writeProjectRecordFile";
import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../envelope/envelopeGraphIndexes";
import { TtscProjectRecordUnwritableError } from "../errors/TtscProjectRecordUnwritableError";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { createHostPathIdentityContext } from "../filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../filesystem/pathIdentityKey";
import { hostInputStateHash } from "../inputs/hostInputStateHash";
import { MISSING_INPUT_STATE } from "../validation/MISSING_INPUT_STATE";
import { RECOVERY_TREE_DIGEST } from "./RECOVERY_TREE_DIGEST";
import type { TtscProjectRegistration } from "./TtscProjectRegistration";
import type { TtscTransformHooks } from "./TtscTransformHooks";
import type { TtscWatchInput } from "./TtscWatchInput";
import { projectMembershipInput } from "./projectMembershipInput";
import { projectRecordDirectories } from "./projectRecordDirectories";

/**
 * What each generation hands a build host in this process: the inputs read for
 * it, what is handed over with its record, and the records that hold them.
 */
const HANDED = new WeakMap<
  TtscCachedProjectTransform,
  {
    /** The generation's own inputs, with the state it recorded. */
    evidenced: readonly TtscWatchInput[];

    /** The pass that observed `routed`, `undefined` for a host without passes. */
    epoch: number | undefined;

    /** Watching snapshot, replaced only when a routing input is new or moved. */
    inputs: readonly TtscWatchInput[];

    /** The successful generation's public and immutable-batch predicates. */
    matchers?: ReturnType<typeof projectMatchers>;

    /** Incremented only when `routed` changes. */
    revision: number;

    /** The configs that routed the project's modules, by lexical spelling. */
    routed: Map<string, TtscWatchInput>;

    /** Lexical spellings of the generation's own inputs. */
    spellings: Set<string>;

    /**
     * The records written, one per host root the generation reached, each with
     * the digest of the bytes written and the file's stamp when it was last
     * seen to stand for this generation.
     */
    written: Map<
      string,
      {
        digest: string;
        revision: number;
        privateStorage: boolean;
        stamp: string | undefined;
      }
    >;
  }
>();

/**
 * Write the project's record to a generation's state and hand it to the host
 * (`TtscTransformHooks.project`), once per delivery.
 *
 * The generation's inputs are read once per generation and process, and the
 * record below the root of each host the generation is delivered to is written
 * from them until a write lands. Configs consulted while routing a module are
 * kept beside them, and a new pass replaces the state of one that moved
 * (`observeRouting`). Only such a change replaces the watching snapshot and
 * requires another write at each host. Observing or inheriting a routing change
 * also clears the per-batch routing answers used by the bridge and restored
 * modules. A public host can edit its set between calls.
 *
 * A new generation takes over the routing configs of the record it replaces, as
 * far as they still hold (`restoredModules.inherit`). The modules they routed
 * may stay in the host's cache, so the record and the watching snapshot both
 * keep them. A snapshot without them would count as a change of each, and the
 * bridge would run every module again after every compile.
 *
 * A fresh-only result with unavailable host observations has no complete
 * dependency closure to put in a record. It returns false without writing or
 * handing over an older record; its delivery marks the host cache volatile.
 *
 * The record's path is the host root's, while a generation is the cache's, and
 * one cache can reach hosts whose roots differ: a caller of `transformTtsc` can
 * hand one cache to hosts of its own, and the adapters' process-wide cache
 * names the root of each delivery by the directory the process runs in at the
 * time. Each host takes the record below its own root, the one place it accepts
 * one. An input the generation recorded no state for, a failed compile's
 * recovery input or a walk file no graph names, is read now, so a refresh at
 * the next build start has a state to compare against. A failed byte read can
 * record an observed directory kind or unavailable-content marker; that marker
 * does not certify physical absence.
 *
 * Persistence writes changed bytes or accepts an identical existing record
 * before initial handoff. Later deliveries reuse that accepted revision while
 * its path still resolves to a regular file. A missing or unavailable record
 * loses acceptance and enters persistence again without rereading generation
 * inputs. So does a record that was marked since: its modules were all told to
 * run, and once one is delivered again, the next change has to be told anew
 * (`TtscProjectRecord.told`). Hosts and bridge readers own current byte proof,
 * including concurrent changes and unreadable/torn bytes; availability here
 * cannot exclude removal after the check. A host that keeps no snapshot of the
 * file, Rollup's cache, is handed the digest of the bytes written for the
 * generation to compare against instead (`TtscProjectRegistration.digest`).
 *
 * A write over another state first moves the signals of the modules the
 * difference reaches (`restoredModules`), since no later proof can find that
 * state again. The bridge of a watching host that depends on them does so
 * itself, for it knows which modules its host is running.
 *
 * A record lives below the host's tool directory, or, when that cannot be
 * written, below the fallback the host accepts (`fallbackToolDirectory`,
 * samchon/ttsc#1480): the first place a write lands is the one handed over,
 * since only a record the adapter can write can move. A place whose files are
 * there and refuse a write is passed over although their bytes are already
 * right (`projectRecordRefusal`). When no write lands this time, a record that
 * is there is handed over all the same: a module handed over without it depends
 * on its own bytes alone, and a host's persistent cache restores it on those
 * whatever its types did; the bytes it holds stand for the last state written,
 * and the next delivery of the generation writes it again. A record that is not
 * there is not handed over, since what a host does with a dependency on a path
 * that does not exist differs per host: the user is told once per session that
 * the host watches each module alone (`warnUnwritableProjectRecord`), and the
 * caller marks the module uncacheable, which keeps a one-shot build and a
 * persistent cache correct. A watching session would serve the module from its
 * watcher's silence after a type-only edit, whether the record is missing or
 * cannot move, so a successful delivery there fails instead
 * (`TtscProjectRecordUnwritableError`); a failed one keeps its own
 * diagnostics.
 *
 * @param inputs The generation's inputs, derived on first call.
 * @param additionalInputs This delivery's config-selection inputs, which can
 *   differ between modules served from the same generation.
 * @param matcher Which modules a change reaches in this successful generation.
 *   Only the bridge and restoration pass immutable batches to `group`.
 * @returns Whether the host was handed the record.
 * @throws {TtscProjectRecordUnwritableError} When a watching session's
 *   successful delivery can be handed no record.
 * @evidence contracts/common.md#principled-implementation Generation observations are retained by lexical input spelling, and routing inputs are kept beside them with the state of the pass that observed them last; each host record is reusable only for the same evidenced snapshot, and bridge registrations receive a new array when that snapshot expands.
 * @evidence contracts/common.md#clear-and-simple-design One generation-owned handoff state separates evidenced inputs, watching snapshot and per-record written version; record serialization and unrecorded host-byte capture remain private helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A fresh-only result cannot manufacture persistent proof from current bytes or an older record; an unavailable accepted record loses persistence acceptance and is recovered by the existing writer rather than forcing a new compile. Fallback remains an explicit host capability, and unavailable records preserve the supported volatility or watching error path.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain snapshot expansion, host roots, write-before-registration, fallback and watching failure; parameters and separated tags follow documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation Record paths come from host-owned directories and actual write/existence outcomes; observation identities use the shared native filesystem context without OS-wide permission or case assumptions.
 * @evidence contracts/performance.md#efficient-algorithms First handoff reads the generation and observes inputs without evidence. Each delivery scans selection spellings. Expansion copies the union and derives membership. An accepted revision costs a stat and a read if another writer touched it. Other revisions sort, encode, compare and write the record. Matching checks at most the smaller of the routed and changed sets before dependency selection. Internal modules share that check and the reverse graph walk.
 * @evidence contracts/performance.md#reuse-equivalent-work Generation evidence and per-host digests are shared while the input revision agrees and the path resolves to a regular file, under fixed generation, root and policy. Observed and inherited routing changes invalidate the shared intersection and every host's prior revision. A lost path invalidates that host's acceptance. Each delivery still registers. Readers and digest comparisons establish on-disk agreement.
 * @evidence contracts/performance.md#bound-retention-and-release-resources WeakMap state holds lexical inputs, evidence and one digest per host record without a byte cap. Registrations can retain earlier snapshots and graph indexes. Each live immutable batch keeps at most one routing answer per generation until routing changes. Records outlive the generation. This operation holds no watcher and does not reclaim old records.
 */
export function notifyProjectRecord(
  project: NonNullable<TtscTransformHooks["project"]>,
  cached: TtscCachedProjectTransform,
  failed: boolean,
  inputs: () => readonly TtscWatchInput[],
  additionalInputs: readonly TtscWatchInput[] = [],
  matcher?: {
    current: NonNullable<TtscProjectRegistration["affected"]>;
    group: NonNullable<TtscProjectRegistration["affected"]>;
  },
): boolean {
  // A fresh-only result has no complete dependency closure to persist. A
  // current read cannot manufacture the evaluation-time facts it lacks.
  if (cached.freshDeliveryOnly === true) return false;
  const filesystem = resultFilesystem(cached.result);
  let handed = HANDED.get(cached);
  if (handed === undefined) {
    const evidenced = inputs().map(unrecordedStateReader(filesystem));
    // Stable snapshots let the bridge skip repeat registrations. A new routing
    // input below replaces the snapshot so its watcher index is refreshed.
    const routed = new Map<string, TtscWatchInput>();
    handed = {
      epoch: cached.deliveryEpoch,
      evidenced,
      inputs: watchingSnapshot(cached, evidenced, routed),
      revision: 0,
      routed,
      spellings: new Set(evidenced.map((input) => input.file)),
      written: new Map(),
    };
    HANDED.set(cached, handed);
  }
  const { evidenced, routed } = handed;
  if (
    observeRouting(handed, cached.deliveryEpoch, additionalInputs, filesystem)
  )
    refreshRouting(cached, handed);
  const matchers =
    matcher === undefined
      ? undefined
      : (handed.matchers ??= projectMatchers(routed, matcher));
  const records = projectRecordDirectories(project).map(
    ({ directory, privateStorage }) => ({
      file: projectRecordFile(directory, cached.tsconfig),
      privateStorage,
    }),
  );
  const stampOf = (candidate: (typeof records)[number]): string | undefined =>
    candidate.privateStorage && !privateProjectRecordAvailable(candidate.file)
      ? undefined
      : recordStamp(candidate.file);
  let record: (typeof records)[number] | undefined;
  let refused: unknown;
  for (const candidate of records) {
    const { file, privateStorage } = candidate;
    const accepted = handed.written.get(file);
    if (
      accepted?.revision === handed.revision &&
      accepted.privateStorage === privateStorage
    ) {
      const stamp = stampOf(candidate);
      if (
        stamp !== undefined &&
        (stamp === accepted.stamp || readProjectRecordFile(file)?.told !== true)
      ) {
        accepted.stamp = stamp;
        record = candidate;
        break;
      }
      handed.written.delete(file);
    }
    try {
      const refusal = projectRecordRefusal(file);
      // The last place still serves a host that only proves it at its start.
      if (
        refusal !== undefined &&
        (project.watching === true || candidate !== records.at(-1))
      )
        throw refusal;
      const previous = readProjectRecordFile(file);
      const next = restoredModules.inherit(previous, {
        ...recordOf(cached, [...evidenced, ...routed.values()]),
        ...(privateStorage ? { privateStorage: true as const } : {}),
        ...(routed.size === 0 ? {} : { routed: [...routed.keys()].sort() }),
      });
      const inherited = (next.routed ?? []).filter((file) => !routed.has(file));
      if (inherited.length !== 0) {
        for (const file of inherited)
          routed.set(file, {
            evidence: next.inputs[file]!,
            file,
            routes: true,
          });
        refreshRouting(cached, handed);
      }
      if (project.signalsModules !== true)
        restoredModules.tell(file, previous, next, matchers?.group);
      handed.written.set(file, {
        digest: writeProjectRecordFile(file, next),
        privateStorage,
        revision: handed.revision,
        stamp: stampOf(candidate),
      });
      record = candidate;
      break;
    } catch (error) {
      refused ??= error;
    }
  }
  record ??= records.find(
    (candidate) =>
      stampOf(candidate) !== undefined &&
      (project.watching !== true ||
        failed ||
        projectRecordRefusal(candidate.file) === undefined),
  );
  if (record === undefined) {
    const primary = records[0]!.file;
    warnUnwritableProjectRecord(primary, refused, project.session ?? cached);
    if (project.watching === true && !failed) {
      throw new TtscProjectRecordUnwritableError(primary, refused);
    }
    return false;
  }
  const registered = handed.inputs;
  const written = handed.written.get(record.file);
  const digest =
    written?.revision === handed.revision &&
    written.privateStorage === record.privateStorage
      ? written.digest
      : undefined;
  project.register({
    ...(digest === undefined ? {} : { digest }),
    ...(matchers === undefined ? {} : { affected: matchers.current }),
    ...(record.privateStorage
      ? { [MANAGED_PROJECT_RECORDS]: true as const }
      : {}),
    failed,
    inputs: () => registered,
    record: record.file,
  });
  return true;
}

/** All consumers of the routing state advance to the same revision. */
function refreshRouting(
  cached: TtscCachedProjectTransform,
  handed: NonNullable<ReturnType<typeof HANDED.get>>,
): void {
  handed.inputs = watchingSnapshot(cached, handed.evidenced, handed.routed);
  handed.matchers?.reset();
  ++handed.revision;
}

/**
 * A config that only routed modules can reroute any of them. The compiler's
 * graph cannot answer for it. Share the check within one immutable batch until
 * a delivery observes or inherits new routing evidence (#3519).
 */
function projectMatchers(
  routed: ReadonlyMap<string, TtscWatchInput>,
  matcher: NonNullable<Parameters<typeof notifyProjectRecord>[5]>,
) {
  const reroutes = (changed: ReadonlySet<string>): boolean => {
    if (routed.size < changed.size) {
      for (const file of routed.keys()) if (changed.has(file)) return true;
    } else {
      for (const file of changed) if (routed.has(file)) return true;
    }
    return false;
  };
  let batches = new WeakMap<ReadonlySet<string>, boolean>();
  const current = (file: string, changed: ReadonlySet<string>): boolean =>
    reroutes(changed) || matcher.current(file, changed);
  const group = (file: string, changed: ReadonlySet<string>): boolean => {
    let all = batches.get(changed);
    if (all === undefined) {
      all = reroutes(changed);
      batches.set(changed, all);
    }
    return all || matcher.group(file, changed);
  };
  PROJECT_BATCH_MATCHERS.set(current, group);
  return {
    current,
    group,
    reset: () => {
      batches = new WeakMap();
    },
  };
}

/** All that a watching host observes for a generation, as one new array. */
function watchingSnapshot(
  cached: TtscCachedProjectTransform,
  evidenced: readonly TtscWatchInput[],
  routed: ReadonlyMap<string, TtscWatchInput>,
): readonly TtscWatchInput[] {
  const membership = projectMembershipInput(cached);
  return [
    ...evidenced,
    ...routed.values(),
    ...(membership === undefined ? [] : [membership]),
  ];
}

/**
 * Take the configs that routed a delivery into what the record holds, and tell
 * whether that changed it (samchon/ttsc#2430).
 *
 * An edit of such a config can leave the generation valid. The generation then
 * outlives the state it was handed over with, and holding that state would
 * report the same edit at every later event. So the first delivery of a new
 * pass replaces every state that moved, its own configs from the routing it
 * used and the others from the generation's view of the disk. The record's
 * bytes change with it, which is the signal for a module the host kept from the
 * earlier state.
 *
 * Inside a pass the first observation stays, because modules were routed by it.
 * A host without passes has no such window, and the later observation wins.
 */
function observeRouting(
  handed: {
    epoch: number | undefined;
    routed: Map<string, TtscWatchInput>;
    spellings: ReadonlySet<string>;
  },
  epoch: number | undefined,
  inputs: readonly TtscWatchInput[],
  filesystem: TtscTransformFilesystemOperations,
): boolean {
  const opened = epoch !== handed.epoch;
  handed.epoch = epoch;
  const current = inputs.filter((input) => !handed.spellings.has(input.file));
  if (opened) {
    const supplied = new Set(current.map((input) => input.file));
    for (const file of handed.routed.keys())
      if (!supplied.has(file)) current.push({ file });
  }
  const read = unrecordedStateReader(filesystem);
  let moved = false;
  for (const input of current) {
    const held = handed.routed.get(input.file);
    if (held !== undefined && held.evidence === input.evidence) continue;
    if (held !== undefined && !opened && epoch !== undefined) continue;
    const observed = read(input);
    if (
      held !== undefined &&
      JSON.stringify(held.evidence) === JSON.stringify(observed.evidence)
    )
      continue;
    handed.routed.set(input.file, { ...observed, routes: true });
    moved = true;
  }
  return moved;
}

/**
 * What tells one writing of the host's file from the next, following linked
 * targets without changing lexical spelling, or nothing for a file that is not
 * available. Byte readability and generation proof remain with readers; an
 * unavailable path must re-enter writing and the host's fallback policy.
 *
 * The mark `told` makes a record longer, so a clock too coarse to separate two
 * writes cannot hide it.
 */
function recordStamp(file: string): string | undefined {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? `${stat.size}:${stat.mtimeMs}` : undefined;
  } catch {
    return undefined;
  }
}

/** The record of a generation over its evidenced inputs. */
function recordOf(
  cached: TtscCachedProjectTransform,
  inputs: readonly TtscWatchInput[],
): TtscProjectRecord {
  const dependencies = cached.externalDependencyInputs ?? [];
  const environmentInputs =
    cached.result.type === "exception"
      ? undefined
      : cached.result.environmentInputs;
  const record: TtscProjectRecord = {
    ...(cached.compilerArguments === undefined
      ? {}
      : { compilerArguments: cached.compilerArguments }),
    ...(dependencies.length === 0 ? {} : { dependencies }),
    ...(environmentInputs === undefined
      ? {}
      : { environmentInputs: EnvironmentInputDigests.of(environmentInputs) }),
    // A result without the list leaves the member out, which says it is unknown.
    ...(cached.result.type === "success" &&
    Array.isArray(cached.result.graph?.globals)
      ? {
          globals: [
            ...envelopeGraphIndexes(envelopeDerivation(cached), cached).globals,
          ].sort(),
        }
      : {}),
    inputs: {},
    membership:
      cached.projectDirectories === undefined
        ? null
        : {
            digest: membershipRecordDigest(
              cached.membershipPolicy,
              cached.projectDirectories,
            ),
            directories: cached.projectDirectories.map(
              (directory) => directory.path,
            ),
            policy: cached.membershipPolicy,
          },
    root: cached.projectRoot,
    signal: 0,
    tsconfig: cached.tsconfig,
    ...(cached.result.type !== "exception" &&
    cached.result.workspaceReplayRequired === true
      ? { workspaceReplayRequired: true as const }
      : {}),
  };
  for (const input of inputs) {
    const digest = RECOVERY_TREE_DIGEST.get(input);
    // Workspace recovery is live-only. Restoring its record requires a new
    // workspace delivery, so keep the separate compiler source slot intact.
    if (digest !== undefined && input.evidence?.workspace === undefined) {
      record.recoveryTree = { file: input.file, digest };
      continue;
    }
    if (input.evidence !== undefined) {
      const { workspace, ...evidence } = input.evidence;
      if (workspace === undefined || evidence.state !== undefined)
        record.inputs[input.file] = evidence;
    }
  }
  return record;
}

/**
 * Give each input the form the record can hold: with the state the generation
 * recorded, or, for one it recorded none for, the host bytes' state read now,
 * one read per input, since a failed compile's recovery inputs are every file
 * of the walk.
 *
 * The state is read through the generation's own view. One from another view
 * would let the record stand for bytes that no compile saw (samchon/ttsc#3941).
 */
function unrecordedStateReader(
  filesystem: TtscTransformFilesystemOperations,
): (input: TtscWatchInput) => TtscWatchInput {
  const identities = createHostPathIdentityContext(filesystem);
  return (input) => {
    if (
      input.evidence?.state !== undefined ||
      input.evidence?.workspace !== undefined ||
      RECOVERY_TREE_DIGEST.has(input)
    )
      return input;
    const hash =
      hostInputStateHash(input.file, filesystem) ?? MISSING_INPUT_STATE;
    const missing = hash === MISSING_INPUT_STATE;
    return {
      evidence: {
        identity:
          input.evidence?.identity ?? pathIdentityKey(input.file, identities),
        missing,
        state: { codec: "host", hash },
        ...(missing ? { unavailable: "missing" as const } : {}),
      },
      file: input.file,
    };
  };
}
