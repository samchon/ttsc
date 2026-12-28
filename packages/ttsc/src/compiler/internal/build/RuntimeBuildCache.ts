import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeTrash } from "../../../internal/RuntimeTrash";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { RuntimeProjectMarker } from "../../../launcher/internal/runtime/RuntimeProjectMarker";
import { readDependencyCache } from "../../../launcher/internal/runtime/readDependencyCache";
import { readPosixDirectoryEntries } from "../../../plugin/internal/source/readPosixDirectoryEntries";
import { recordCacheFileUse } from "../../../plugin/internal/source/recordCacheFileUse";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import { EnvironmentInputDigests } from "../input/EnvironmentInputDigests";
import { RuntimeBuildAdmission } from "./RuntimeBuildAdmission";
import { RuntimeBuildExplanation } from "./RuntimeBuildExplanation";
import { RuntimeEmitBundle } from "./RuntimeEmitBundle";
import { RuntimeIncrementalState } from "./RuntimeIncrementalState";
import type { RuntimeOutputDelivery } from "./RuntimeOutputDelivery";
import { isAbsoluteLocalProjectInputPath } from "./isAbsoluteLocalProjectInputPath";

/**
 * Persist completed private runtime emits as checksummed, atomically published
 * documents: a JSON record and, beside it, a raw bundle of the output bytes.
 * Readers copy admitted bytes into their own run directory as files or one lazy
 * runtime bundle, so collection cannot remove an executing emit. Input
 * discovery and producer-proof admission belong to the supplied owners.
 *
 * A producer reports every input observation it made. A request names its
 * document by everything except the filesystem's state and proves it by
 * replaying those observations, so a hit observes no input to find it and keeps
 * one document per build configuration. The name is further split by the
 * environment variables the build's plugins recorded reading: a build is stored
 * and parked under the values of exactly the variables it read, and the
 * variable sets builds of a name read are registered beside its documents, so
 * every value keeps its own build. A request that cannot be named builds at
 * once and stores nothing (samchon/ttsc#2858).
 *
 * No file holds the value of a variable, since such a value can be a token and
 * CI uploads cache folders. A document names its request by a digest and keeps
 * a digest per recorded variable. A request that proves the document gets the
 * values from its own environment (`EnvironmentInputDigests`,
 * samchon/ttsc#3916).
 *
 * Storing a fresh build reads every output back and replays its proof, which
 * cost more than the build when it ran before the program started
 * (samchon/ttsc#1859). A caller that runs a program therefore takes the
 * publication and advances it while the program runs. When the program ends
 * first, the build is parked: its output directory moves into the store by one
 * rename, beside a job holding the result and what proving it needs. The next
 * request of the same build proves the parked build and, if it holds, moves its
 * outputs into its own run by another rename, without compiling or reading
 * them; a caller that cannot run a program publishes it in place instead. A
 * parked emit takes priority over a stored check failure when its inputs
 * return. Managed copies of completed publications serve as fallbacks for a
 * torn pair.
 *
 * @evidence contracts/common.md#principled-implementation Hashed identities select a checksummed JSON record. RuntimeEmitBundle binds its index and exact bytes to the record. A parked job instead covers the producer's proof, output names, identities, sizes and timestamps. Damage preserving all those facts is undetectable until a separate byte witness exists. Native normalization rejects absolute, dot, parent and Windows drive-relative output coordinates. Relocation changes producer output coordinates and private-root stream text while retaining source paths.
 * @evidence contracts/common.md#clear-and-simple-design One operation coordinates lookup, proof, restore, adoption and publication, and one Publication hands the deferred part to its caller; RuntimeEmitBundle owns lazy byte representation, while the identity, the replay and producer validation remain separate callbacks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Misses execute the original build exactly once; failed or absent proofs never manufacture successful output. Every transported output must be a normalized private descendant, without filename or consumer-name exceptions.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes persistent storage, run-owned copies and proof ownership; run states callback stability and failure behavior, and private helper comments identify byte, path and relocation domains.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths, lstat, relative/join and rename own storage and containment, including Windows drive-relative rejection. Source coordinates remain unchanged; transported symlinks are refused rather than followed.
 * @evidence contracts/performance.md#efficient-algorithms Lookup probes one document per registered variable set. Runtime restoration copies the bundle and verifies its bodies once. Ordinary SDK restoration writes each verified output. Fresh deferred handoff and adoption stat each output once and sort the rows to remove enumeration order. Moving the tree reads no output bodies. Deferred publication checks stamps in its size pass and after its last yield. It reads up to eight outputs at a time.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal identities reuse completed emits only after producer admission and a replay that holds; a hit proves its inputs once, a publication brackets its build with a second proof, and an adopted parked build, proven by its adoption, is stored without a third. A restored run owns its copied bytes and rebased output ledger; an adopting run owns the moved outputs; one run at a time produces a request (RuntimeBuildAdmission) and the others wait once for its build to be stored or parked and reuse it, or build at once when it was not, publishers cannot expose partial documents, and only one adopter can take a parked build.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A record and its bundle are each capped at 128 MiB. Collecting either half or its environment registration can cost a hit. Failed checks preserve parked emits until reuse, replacement or collection. Replacement retires only completed parks of the same variant. Managed stores also require the earlier directory identity. Documents held for the seed search end when the build returns. Staging cleanup runs in finally and run owners release output. Cleanup failures can retain files.
 */
export namespace RuntimeBuildCache {
  const FORMAT = "ttsx-runtime-build-v4";
  const MAX_BYTES = 128 * 1024 * 1024;

  /** A result as a document holds it, with digests for the recorded values. */
  type StoredBuildResult = Omit<TtscBuildResult, "environmentInputs"> & {
    environmentInputs?: Readonly<Record<string, string>>;
  };

  /** A {@link run} request. */
  type RunRequest = {
    /** Collected single-file cache root, or undefined to bypass persistence. */
    directory?: string;
    /** Current project boundary for a system build store and its run. */
    canChange?: (directory: string) => boolean;
    /** Qualified run containing this build's isolated output. */
    runDir?: string;
    /** Empty private output directory owned by this build's caller. */
    emitDir: string;
    /** Source runtime consumers read run-owned bundled outputs lazily. */
    bundle?: boolean;
    /** Selected project, retained in actionable decision observations. */
    project?: string;
    /** Project root used to anchor run-private incremental check directories. */
    projectRoot?: string;
    /** Additional roots beside projectRoot for private temp containment. */
    additionalProjectRoots?: readonly string[];
    /** Reuse check state on misses, and emit seeds only for compiler emits. */
    incremental?: boolean | "check";
    /**
     * Everything that selects the build except the state of the filesystem, or
     * undefined to build without the store. A stored result is found by it
     * without observing any input and proven by `replay`.
     */
    identity: () => string | undefined;
    /**
     * Replay the stored result's own input observations against the disk:
     * undefined when every one holds, otherwise the path that moved, or an
     * empty string when the result carries no replayable observations.
     */
    replay: (
      result: TtscBuildResult,
      emitDir: string,
      first?: readonly string[],
    ) => string | undefined;
    /**
     * Largest document, outputs included, that is published, in bytes. A larger
     * build is not published but can still be parked. Defaults to 128 MiB;
     * tests inject a smaller one.
     */
    maxBytes?: number;
    /**
     * Told each decision, how many output bodies its publication read and how
     * many stored or parked documents the request has read, for a caller that
     * measures the store's work.
     */
    onDecision?: (decision: {
      outcome: string;
      reason?: string;
      outputReads: number;
      documentReads: number;
    }) => void;
    /**
     * Whether a finished build may be kept and restored. Absent, only a build
     * with status 0 is. An emit-only request also keeps a build that completed
     * normally with diagnostics, and restores its status and diagnostics
     * (samchon/ttsc#2159).
     */
    storable?: (result: TtscBuildResult) => boolean;
    /** Producer-specific proof, with its original private output root. */
    admit: (result: TtscBuildResult, emitDir: string) => boolean;
    /** Original build operation, including its diagnostic policy. */
    build: (incremental?: {
      /** Open the run-private check state; only a build that asks creates it. */
      checkDir?: () => string | undefined;
      incrementalEmit?: boolean;
      seedEmit?: () => RuntimeIncrementalState.EmitSeed | undefined;
      seedCheckOnly?: () => boolean;
    }) => TtscBuildResult;
    /**
     * Complete a fresh result with the observations its proof needs, at
     * publication; the result returned to the caller does not carry them.
     */
    record?: (result: TtscBuildResult) => TtscBuildResult;
    /** `record` in bounded steps, for a publication run while a program runs. */
    recordSteps?: (result: TtscBuildResult) => Generator<void, TtscBuildResult>;
    /** `replay` in bounded steps, for the same purpose. */
    replaySteps?: (
      result: TtscBuildResult,
      emitDir: string,
      first?: readonly string[],
    ) => Generator<void, string | undefined>;
    /**
     * Take a fresh build's publication instead of running it before return. The
     * caller advances it while the program executes and parks what is left when
     * the program ends first. A caller unable to launch must abandon the
     * build.
     */
    defer?: (publication: Publication) => void;
    /** Owned run directory whose launcher parks this process's builds. */
    parkIn?: string;
    /**
     * Told when a fresh build is left in `parkIn` for its run owner to park.
     * Its proof runs later, against the stamps its compile was taken under, so
     * the caller must not touch what the build read until then.
     */
    onParkRequest?: () => void;
    /** What publishing a parked build needs from this request, serializable. */
    parked?: () => unknown;
    /** `record` for a parked build, from the state `parked` returned. */
    recordParked?: (result: TtscBuildResult, state: unknown) => TtscBuildResult;
    /**
     * The value a variable has in the environment the build's processes run
     * under. A plugin's recorded reads of such variables select the document,
     * so each value keeps its own build (samchon/ttsc#1870).
     */
    environmentValue?: (name: string) => string | undefined;
  };

  /**
   * Reuse a proven private emit, or invoke the original producer once. The
   * identity names the request, or is undefined to decline caching. The replay
   * proves the stored result, and only a result carrying replayable
   * observations is published. A name holds one document per value of the
   * environment variables a build recorded reading, read through
   * `environmentValue`. Admission must validate the producer's extra input
   * observations; the second argument is the output root that producer actually
   * used. Cache IO or cache-admission failure costs reuse only. Errors thrown
   * by the original build retain their normal failure policy. With `defer`, a
   * fresh or adopted build returns before it is stored and the caller owns its
   * publication. With `parkIn`, the run owner receives the park request through
   * the private run directory, before any adoption takes a build from the
   * store.
   *
   * A miss is produced by one run at a time. The producer holds the request's
   * admission from the miss until its build is stored, parked or abandoned. A
   * build refused for its size releases it at once, since it is findable only
   * once parked at program end. A run that misses meanwhile waits and looks
   * again, once: when it misses again, because the build failed or was not
   * stored, it builds at once without waiting for another producer. A `parkIn`
   * build, whose launcher parks it only when the program ends, publishes at
   * once when a run is waiting for it, and is left to the launcher when that
   * refuses it for size alone. A run that adopts a parked build holds the
   * admission, when free, until it is stored, parked again or abandoned. A new
   * holder checks for records, parks and variable sets published since lookup,
   * including replacements of refused entries. Both paths allow one retry
   * through the normal proofs. Managed stores retain parked outputs for
   * recovery. Only a completed publication moves their lookup behind the
   * archive. Recovery checks the original parked job and its outputs before
   * serving a completed proof. An older marker leaves recording to recovery.
   *
   * @evidence contracts/common.md#principled-implementation Lookup admits producer inputs and replays the stored observations. Before delivery, all coordinates must relocate inside the run and every claimed output must appear in the validated index. Proof refusals carry diagnostic paths only. Publication brackets the build with a second proof.
   * @evidence contracts/common.md#clear-and-simple-design Identity, proof and build callbacks expose their independent responsibilities while the operation alone owns storage and restore cleanup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed check may supply an output-free verdict. A parked job must describe an emit. Malformed documents fall through to another candidate or the real producer before policy or delivery.
   * @evidence contracts/common.md#meaningful-documentation Native prose states what names and what proves a build, producer-root coordinates, callback error policy and recoverable cache IO.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat refuses links. Relocation uses native separators and requires a normalized absolute path before resolving an alternate spelling. Distinct keys cannot relocate to one output.
   * @evidence contracts/performance.md#efficient-algorithms Only a record that passes admission and replay needs a delivery index. A hit checks membership while relocating each provenance key once. Only the bundle can become a hard link, so the record's use time advances after delivery succeeds. The new holder compares record metadata, park names and set registrations. A compiler can seed a rebuild from a refused record. Adoption and seeding check for parked outputs before reading the job. They verify its checksum and sort one stamp per file during the move check. Fresh deferred delivery takes that stamp before exposing files. Publication verifies the population on both sides of its reads.
   * @evidence contracts/performance.md#reuse-equivalent-work Each registered variable set with its current values names one candidate under the request digest. Seeding reuses a parse or its refusal under the same native stamp. Read failures leave no answer. Managed publication reuses the encoded record for an unfinished job. Only archive failure opens its copy, bound to the job checksum and output directory identity. Both paths require matching producer proof, replay and output coordinates. A waiter retries once before building.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Compiler emit seeds retain parsed candidates up to the per-document limit across lookup. Their count depends on the store. A retry, a refused receipt, adoption, seeding or build completion clears them. Publication checks each record and bundle against its byte ceiling. Caller-owned stores prune only the replaced variant after the earlier outputs have arrived. Partial restores roll back and staging removal is attempted in finally. Collector failures can retain files.
   */
  export function run(props: RunRequest): TtscBuildResult {
    return serve(props, false);
  }

  /** A retry after observing a producer or its publication never waits again. */
  function serve(props: RunRequest, waited: boolean): TtscBuildResult {
    const storable = (result: TtscBuildResult | undefined): boolean =>
      result !== undefined && (props.storable?.(result) ?? result.status === 0);
    const maxBytes = props.maxBytes ?? MAX_BYTES;
    // Output bodies the current publication has read, for onDecision.
    let outputReads = 0;
    // The documents this request has read, by file, under the native identity
    // each had. The seed search after a refused lookup uses the same document
    // and reads it again only when another publisher replaced the file.
    // Only a compiler emit can ask for a refused document again (#3330).
    const documents =
      props.incremental === true
        ? new Map<string, { identity: string; value?: unknown }>()
        : undefined;
    let documentReads = 0;
    const stamp = (stat: fs.BigIntStats): string =>
      [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    const readDocument = <T>(
      file: string,
      stat: fs.BigIntStats,
      parse: (text: string) => T,
    ): T => {
      // Parking has no size limit. A job above the seed reader's limit can
      // still be adopted, but no later seed can borrow its parsed copy (#3330).
      if (documents === undefined || stat.size > maxBytes) {
        documentReads++;
        return parse(fs.readFileSync(file, "utf8"));
      }
      const identity = stamp(stat);
      const held = documents.get(file);
      if (held?.identity === identity) {
        if (!("value" in held)) throw new Error("invalid runtime document");
        return held.value as T;
      }
      documentReads++;
      // A failed read can recover. Only bytes we actually read can establish
      // a parse refusal for a later seed search (#3546).
      const text = fs.readFileSync(file, "utf8");
      let value: T;
      try {
        value = parse(text);
      } catch (error) {
        documents.set(file, { identity });
        throw error;
      }
      documents.set(file, { identity, value });
      return value;
    };
    const report = (
      outcome: string,
      reason?: string,
      key?: string,
      outputs?: number,
      materialized?: number,
      detail?: string,
    ) => {
      RuntimeBuildExplanation.report({
        outcome,
        reason,
        key,
        project: props.project,
        outputs,
        materialized,
        detail,
      });
      props.onDecision?.({ outcome, reason, outputReads, documentReads });
    };
    if (props.directory === undefined) {
      report("bypassed", "persistence-disabled");
      return props.build();
    }
    // Inputs that moved in earlier proofs of this request, asked first by the
    // next replay; the record that keeps them is named once the key is known.
    let moved: string[] = [];
    let movedFile: string | undefined;
    const noteMoved = (file: string): void => {
      moved = [file, ...moved.filter((entry) => entry !== file)].slice(0, 16);
      if (movedFile !== undefined)
        try {
          if (props.canChange === undefined)
            fs.writeFileSync(movedFile, JSON.stringify(moved));
          else if (
            props.canChange(path.dirname(movedFile)) &&
            fs
              .lstatSync(movedFile, { throwIfNoEntry: false })
              ?.isSymbolicLink() !== true
          ) {
            const temporary = movedFile + "." + crypto.randomUUID() + ".tmp";
            try {
              fs.writeFileSync(temporary, JSON.stringify(moved), {
                flag: "wx",
              });
              fs.renameSync(temporary, movedFile);
            } finally {
              if (props.canChange(path.dirname(temporary)))
                fs.rmSync(temporary, { force: true });
            }
          }
        } catch {
          /* Only the order of a later replay depends on it. */
        }
    };
    let request: string | undefined;
    try {
      request = props.identity();
    } catch {
      /* A request that cannot be named builds. */
    }
    if (request === undefined) {
      report("ineligible", "build-identity-unavailable");
      return props.build();
    }
    const identity = identityKey(request);
    /**
     * Whether the request still has its name. What changed since may have
     * reached the compiler, and the outputs then belong to another request.
     */
    const current = (): boolean => props.identity() === request;
    /** Validate the required result fields before asking producer policy. */
    const answers = (document: {
      identity?: unknown;
      emitDir?: unknown;
      result?: StoredBuildResult;
    }): boolean =>
      document.identity === identity &&
      typeof document.emitDir === "string" &&
      path.isAbsolute(document.emitDir) &&
      validResult(document.result, false) &&
      storable(document.result);
    /** A damaged park can supply neither a completed emit nor a seed (#3327). */
    const readJob = (file: string, stat: fs.BigIntStats) => {
      const job = readDocument(file, stat, (text) =>
        unsealJob(JSON.parse(text)),
      );
      return job !== undefined &&
        job.identity === identity &&
        storable(job.result)
        ? job
        : undefined;
    };
    /**
     * The stored result with the values that its recorded variables have for
     * this request, or undefined when one of them has another value now.
     */
    const withValues = (
      stored: StoredBuildResult,
    ): TtscBuildResult | undefined => {
      const { environmentInputs: digests } = stored;
      if (digests === undefined) return stored;
      const environmentInputs = EnvironmentInputDigests.restore(
        digests,
        (name) => props.environmentValue?.(name),
      );
      return environmentInputs === undefined
        ? undefined
        : { ...stored, environmentInputs };
    };
    /** Why a stored result may not be restored now, or undefined. */
    const unrestorable = (
      result: TtscBuildResult,
      emitDir: string,
    ): string | undefined => {
      if (!props.admit(result, emitDir))
        return "unproved runtime cache document";
      const changed = props.replay(result, emitDir, moved);
      if (changed) noteMoved(changed);
      return changed === undefined
        ? undefined
        : "runtime input moved: " + changed;
    };
    /**
     * Why a fresh result may not be published, as a reason and an optional
     * detail naming what moved, or undefined.
     */
    function* unpublishable(
      result: TtscBuildResult,
      emitDir: string,
    ): Generator<void, readonly [reason: string, detail?: string] | undefined> {
      if (result.compilerObservations === undefined)
        return ["compiler-observations-unavailable"];
      if (!current()) return ["inputs-changed", "build identity changed"];
      if (!props.admit(result, emitDir)) return ["producer-proof-refused"];
      // Nothing moved since the compiler read it, so the observations describe
      // the disk the next lookup will be compared with.
      yield;
      const changed =
        props.replaySteps === undefined
          ? props.replay(result, emitDir, moved)
          : yield* props.replaySteps(result, emitDir, moved);
      if (changed) noteMoved(changed);
      return changed === undefined
        ? undefined
        : ["inputs-changed", "runtime input moved: " + changed];
    }
    const directory = props.directory;
    if (props.canChange?.(directory) === false) return props.build();
    const inline = props.defer === undefined && props.parkIn === undefined;
    const launcherAdopts =
      props.canChange !== undefined &&
      props.parkIn === undefined &&
      props.defer !== undefined;
    const parkReceiptRun = launcherAdopts ? props.runDir : props.parkIn;
    const requiresParkReceipt =
      props.canChange !== undefined && parkReceiptRun !== undefined;
    if (
      (launcherAdopts && parkReceiptRun === undefined) ||
      (parkReceiptRun !== undefined &&
        props.canChange?.(path.join(parkReceiptRun, PARKS_DIRNAME)) === false)
    )
      return props.build();
    // A plugin's environment reads are reported by its build, after the
    // request is named, so they cannot name the request's document. Each build
    // is stored and parked under the identity and the values of exactly the
    // variables it read, and every variable set a build of this identity read
    // is registered beside its documents, one immutable file per set. Check
    // state can be the only document a build leaves (#3362). A request
    // tries each registered set with its current values, so every value of a
    // read variable keeps its own build, a newly read variable leaves the
    // builds of other sets reachable, and concurrent runs cannot unregister one
    // another's sets (samchon/ttsc#1870). A build that read no declared
    // variable is stored under the identity itself.
    const lockDir = path.join(directory, identity + ".lock");
    const sets = path.join(directory, identity + ".environment");
    const keyOf = (names: readonly string[]): string =>
      environmentKey(
        identity,
        names.map((name) => [
          name,
          EnvironmentInputDigests.digest(
            props.environmentValue?.(name) ?? null,
          ),
        ]),
      );
    /** The variables `result`'s plugins recorded reading, name-ordered. */
    const readNames = (result: TtscBuildResult): string[] =>
      Object.keys(result.environmentInputs ?? {}).sort();
    // Only a build that read the exact set can repair its address (#3328).
    // Remember mismatches so registration never rereads valid files.
    let damagedSets: Map<string, string> | undefined;
    /** Register `names` as a variable set some build of this identity read. */
    const register = (names: readonly string[]): void => {
      if (names.length === 0 || props.canChange?.(sets) === false) return;
      const text = JSON.stringify(names);
      const file = path.join(sets, digest(text) + ".json");
      if (!damagedSets?.has(file) && fs.existsSync(file)) return;
      // Collection removes an emptied set directory, so a write that lost it
      // between creating it and renaming into it tries once more.
      for (let attempt = 0; attempt < 2; ++attempt) {
        const temporary = path.join(sets, `${crypto.randomUUID()}.tmp`);
        try {
          if (prepareDirectory(sets, props.canChange) !== "ready") return;
          const prior = fs.lstatSync(file, { throwIfNoEntry: false });
          if (prior !== undefined && !prior.isFile()) return;
          fs.writeFileSync(temporary, text, { flag: "wx" });
          if (props.canChange?.(sets) === false) return;
          // Concurrent publishers of this address write the same bytes.
          fs.renameSync(temporary, file);
          damagedSets?.delete(file);
          return;
        } catch {
          try {
            if (props.canChange?.(sets) !== false) fs.unlinkSync(temporary);
          } catch {
            /* Never written, or collection owns it. */
          }
        }
      }
    };
    // The keys this request can be stored under: each registered set with its
    // current values, most recently used first, then the identity itself.
    const candidates: { key: string; set?: string; refused?: string }[] = [];
    try {
      const registered: { names: string[]; set: string; used: bigint }[] = [];
      for (const name of props.canChange?.(sets) === false
        ? []
        : fs.readdirSync(sets)) {
        if (!name.endsWith(".json")) continue;
        const set = path.join(sets, name);
        let stat: fs.BigIntStats | undefined;
        try {
          stat = fs.lstatSync(set, { bigint: true });
          if (!stat.isFile()) continue;
          const bytes = fs.readFileSync(set);
          const names: unknown =
            name === digest(bytes) + ".json"
              ? JSON.parse(bytes.toString("utf8"))
              : undefined;
          if (
            Array.isArray(names) &&
            names.length !== 0 &&
            names.every(
              (entry, i) =>
                typeof entry === "string" && (i === 0 || names[i - 1] < entry),
            )
          ) {
            registered.push({ names, set, used: stat.mtimeNs });
            continue;
          }
        } catch {
          /* Collected or torn: its builds are tried under another set or not. */
        }
        if (stat !== undefined)
          (damagedSets ??= new Map()).set(set, stamp(stat));
      }
      for (const entry of registered.sort((a, b) => Number(b.used - a.used)))
        candidates.push({ key: keyOf(entry.names), set: entry.set });
    } catch {
      /* No build of this identity has registered a variable set yet. */
    }
    candidates.push({ key: identity });
    const key = candidates[0]!.key;
    // A stored build is two files. The record is checksummed JSON carrying the
    // proof and the producer's result, as it always was, so it stays readable
    // to whoever inspects the directory. The output bytes live beside it in
    // the run bundle's own raw layout, bound to the record by its checksum, so
    // restoring them is one file copy instead of decoding text. Builds whose
    // publication their run did not finish are parked beside them, each with
    // its outputs and what publishing them still needs (`park`).
    const documentOf = (key: string) => ({
      file: path.join(directory, key + ".json"),
      bodies: path.join(directory, key + ".bundle"),
      parked: path.join(directory, key + ".pending"),
    });
    const parkDestination = (key: string): string =>
      path.join(
        documentOf(key).parked,
        `${Date.now()}-${process.pid}-${crypto.randomUUID()}`,
      );
    movedFile = path.join(directory, identity + ".moved.json");
    try {
      const recorded: unknown =
        props.canChange !== undefined && !fs.lstatSync(movedFile).isFile()
          ? undefined
          : JSON.parse(fs.readFileSync(movedFile, "utf8"));
      if (
        Array.isArray(recorded) &&
        recorded.every((entry) => typeof entry === "string")
      )
        moved = recorded as string[];
    } catch {
      /* No input of this request has moved yet. */
    }
    /**
     * Restore the stored build of `candidate`, or report why it cannot serve. A
     * candidate with no document answers `"missing"` without a report, so a
     * request reports one miss for all of its candidates.
     */
    const lookup = (
      candidate: (typeof candidates)[number],
    ): TtscBuildResult | "missing" | undefined => {
      const { key } = candidate;
      const { file, bodies } = documentOf(key);
      let delivery: RuntimeOutputDelivery | undefined;
      let operation = "lookup";
      let stat: fs.BigIntStats | undefined;
      try {
        if (props.canChange?.(directory) === false) return "missing";
        stat = fs.lstatSync(file, { bigint: true });
        operation = "document-validation";
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes)
          throw new Error("unusable runtime cache document");
        const { record, entry } = readDocument(file, stat, parseRecord);
        if (!answers(entry)) throw new Error("unproved runtime cache document");
        operation = "input-proof";
        const stored = withValues(entry.result);
        if (stored === undefined)
          throw new Error("unproved runtime cache document");
        const refused = unrestorable(stored, entry.emitDir);
        if (refused !== undefined) throw new Error(refused);
        // A stale input takes precedence over a damaged bundle. Record it for
        // the next replay before spending work on any output names (#3329).
        operation = "document-validation";
        const document = RuntimeEmitBundle.inspect(bodies);
        if (document.annex !== record.hash)
          throw new Error("runtime cache outputs belong to another record");
        const names = document.index.rows;
        if (stored.checkFailed === true) {
          if (names.size !== 0)
            throw new Error("unexpected outputs for failed check");
          recordCacheFileUse(file);
          recordCacheFileUse(bodies);
          if (candidate.set !== undefined) recordCacheFileUse(candidate.set);
          report("hit", undefined, key, 0, 0);
          return stored;
        }
        if (names.size === 0) throw new Error("empty runtime cache document");
        // Reject bad coordinates before installing the run's artifact (#3258).
        const relocated = relocate(stored, entry.emitDir, props.emitDir, names);
        operation = "output-restoration";
        if (
          props.canChange !== undefined &&
          !canMoveTree(props.emitDir, props.canChange)
        )
          throw new Error("unsafe runtime restore destination");
        // Only the bundle can become a hard link with validated timestamps.
        // Touching the record before a failed restore looks like a peer
        // replacement to admission and invalidates the seed read (#3546).
        recordCacheFileUse(bodies);
        // The run owns one complete file, so collection of the persistent
        // document cannot remove an active child's bytes. A restore verifies
        // every body against the index, so a damaged document is a miss here
        // rather than an error in whoever reads the artifact next.
        const bundled =
          props.bundle === true &&
          document.bundleable &&
          RuntimeEmitBundle.restore(bodies, props.emitDir, document);
        if (!bundled)
          delivery = RuntimeEmitBundle.extract(
            bodies,
            props.emitDir,
            [],
            document,
          );
        recordCacheFileUse(file);
        if (candidate.set !== undefined) recordCacheFileUse(candidate.set);
        // The document's bytes are immutable and checksummed, and the proof
        // above held at one instant. Restoring reads no input, so a second
        // proof could only move that instant: the run would be as old as its
        // sources either way, at twice the proof's cost (samchon/ttsc#1852).
        // Publication still brackets the build.
        report("reused", undefined, key, names.size, bundled ? 1 : names.size);
        if (bundled) relocated.bundledOutputs = true;
        return relocated;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        delivery?.rollback();
        if (operation === "lookup" && code === "ENOENT") return "missing";
        if (!waited && stat !== undefined) candidate.refused = stamp(stat);
        report(
          "miss",
          operation + "-failed",
          key,
          undefined,
          undefined,
          error instanceof Error ? error.message : String(error),
        );
        return undefined;
      }
    };
    /** Only a proven compiler marker may relax the directory guard. */
    const outputGuard = (
      emitDir: string,
      result: TtscBuildResult,
      markers?: RuntimeProjectMarker.Proofs,
    ) =>
      markers === undefined || props.canChange === undefined
        ? props.canChange
        : (current: string) =>
            readDependencyCache.canUseEmit(
              emitDir,
              current,
              result.emittedSources ?? {},
              props.canChange,
              markers,
            );
    /**
     * Publish `result`, built with its outputs under `emitDir` and now found
     * under `outputs`, one bounded step per iteration. The generator returns
     * whether a record was written; every refusal is reported where it occurs.
     */
    function* publication(
      fresh: TtscBuildResult,
      emitDir: string,
      outputs: string,
      record: (result: TtscBuildResult) => Generator<void, TtscBuildResult>,
      options: {
        /** Called once `record` completed. */
        onRecorded?: (result: TtscBuildResult) => void;
        /** Keep the proved payload only after committing both public files. */
        onPublished?: (payload: string, hash: string) => void;
        /**
         * The result's inputs were proven just now, by the lookup that adopted
         * it, so publication does not prove them a second time.
         */
        proven?: boolean;
        /** Read the outputs on the thread pool; the caller awaits the yield. */
        parallel?: boolean;
        markerProofs?: RuntimeProjectMarker.Proofs;
        /** Evidence from before the first handoff to a deferred caller. */
        outputStamp?: string;
      } = {},
    ): Generator<void | Promise<unknown>, boolean | "oversized"> {
      outputReads = 0;
      const result = yield* record(fresh);
      options.onRecorded?.(result);
      // The document is named by the values of exactly the variables this
      // build read, which a request with those values computes from its set.
      const reads = readNames(result);
      const key = keyOf(reads);
      const { file: targetFile, bodies: targetBodies } = documentOf(key);
      yield;
      const refused =
        options.proven === true
          ? undefined
          : yield* unpublishable(result, emitDir);
      if (refused !== undefined) {
        report(
          "not-recorded",
          refused[0],
          key,
          undefined,
          undefined,
          refused[1],
        );
        return false;
      }
      yield;
      const names: { file: string; name: string; size: number }[] = [];
      const allowed = outputGuard(emitDir, result, options.markerProofs);
      const stamps: string[] | undefined =
        options.outputStamp === undefined ? undefined : [];
      let outputBytes = 0;
      const pending = result.checkFailed ? [] : [outputs];
      while (pending.length !== 0) {
        const current = pending.pop()!;
        if (allowed?.(current) === false)
          throw new Error("unsafe runtime publication outputs");
        for (const child of fs.readdirSync(current, { withFileTypes: true })) {
          const target = path.join(current, child.name);
          if (child.isSymbolicLink()) throw new Error("aliased runtime output");
          if (child.isDirectory()) pending.push(target);
          else if (child.isFile()) {
            const name = path.relative(outputs, target);
            const size =
              stamps === undefined
                ? fs.lstatSync(target).size
                : stampOutput(stamps, name, target);
            names.push({ file: target, name, size });
            outputBytes += size;
          } else throw new Error("nonordinary runtime output");
        }
      }
      if (stamps !== undefined && outputStamp(stamps) !== options.outputStamp)
        throw new Error("changed parked runtime outputs");
      if (names.length === 0 && !result.checkFailed) {
        report("not-recorded", "no-emitted-outputs", key);
        return false;
      }
      // Publishing directly from a park must check the producer's listing
      // before dropping it from the stored record (#3295).
      let publicationResult = result;
      if (outputs !== props.emitDir) {
        const index = new Set<string>();
        for (const { name } of names) index.add(name);
        publicationResult = relocate(result, emitDir, emitDir, index);
      }
      // The compiler's emitted-file listing repeats outputs the provenance and
      // the bundle already name, and nothing that restores a build reads it,
      // so the record does not carry every output path a second time.
      const {
        emittedFiles: _listed,
        checkedFiles: _checked,
        lintedFiles: _linted,
        ...recorded
      } = publicationResult;
      const payload = JSON.stringify({
        identity,
        emitDir,
        result: withDigests(recorded),
      });
      const hash = digest(payload);
      // The header line carries the format and the payload's hash, so a lookup
      // hashes the payload's exact text and parses it once, rather than
      // parsing it as an escaped string first.
      const text = `${JSON.stringify({ format: FORMAT, hash })}\n${payload}`;
      // The sizes decide before any body is read. A build over the limit is
      // not published, but parking it has no limit, so the caller can still
      // park it for the next run (samchon/ttsc#2153). The index adds a path
      // and a hash per output to the bodies.
      if (outputBytes > maxBytes) {
        report("not-recorded", "output-byte-limit", key);
        return "oversized";
      }
      if (
        Buffer.byteLength(text) > maxBytes ||
        !RuntimeEmitBundle.fits(names, outputBytes, hash, maxBytes)
      ) {
        report("not-recorded", "document-byte-limit", key);
        return "oversized";
      }
      // Reading thousands of outputs is the longest part of a publication.
      // A run that publishes while its program executes reads them eight at a
      // time on the thread pool, a third of the time one by one took on
      // Windows, where each open pays the filesystem filter stack; an inline
      // publication reads them in batches it can stop between.
      const files: [string, Buffer][] = new Array(names.length);
      if (options.parallel === true)
        for (let start = 0; start < names.length; start += 512) {
          const end = Math.min(names.length, start + 512);
          let next = start;
          let failure: unknown;
          yield Promise.all(
            Array.from({ length: Math.min(8, end - start) }, async () => {
              while (next < end && failure === undefined) {
                const index = next++;
                try {
                  const { name, file } = names[index]!;
                  files[index] = [name, await fs.promises.readFile(file)];
                  outputReads++;
                } catch (error) {
                  failure ??= error;
                }
              }
            }),
          );
          if (failure !== undefined) throw failure;
        }
      else
        for (let index = 0; index < names.length; ++index) {
          const { name, file } = names[index]!;
          files[index] = [name, fs.readFileSync(file)];
          outputReads++;
          if ((index + 1) % 256 === 0) yield;
        }
      // A body that changed since the walk is not published under its size.
      if (files.some(([, bytes], i) => bytes.length !== names[i]!.size))
        throw new Error("runtime output changed during publication");
      yield;
      // The consumer can replace a script between batches without changing
      // its length. Close the observation after the last yield (#3414).
      if (
        options.outputStamp !== undefined &&
        captureOutputs(outputs, allowed) !== options.outputStamp
      )
        throw new Error("runtime outputs changed during publication");
      if (props.canChange !== undefined)
        for (const [name, bytes] of files) {
          if (!systemTempOutsideProject.isProjectMarker(path.basename(name)))
            continue;
          const output = path.join(outputs, name);
          const marker = options.markerProofs?.[output];
          if (
            marker === undefined ||
            digest(bytes) !== marker.output ||
            !RuntimeProjectMarker.matches(
              output,
              result.emittedSources?.[output],
              marker,
            )
          )
            throw new Error("unproved runtime project marker");
        }
      const prepared = prepareDirectory(directory, props.canChange);
      if (prepared === "refused") return false;
      if (prepared === "aliased") {
        report("not-recorded", "aliased-cache-directory", key);
        return false;
      }
      // The set is registered first and the record last, so a request that
      // finds the set finds the record once it exists. The outputs precede the
      // record, so a record is never visible before the bundle it names; a
      // reader that meets a newer bundle under an older record sees the
      // checksum differ and builds.
      const staging = crypto.randomUUID();
      let temporary: string | undefined = path.join(
        directory,
        `${key}.${staging}.bundle.tmp`,
      );
      try {
        if (!RuntimeEmitBundle.archive(temporary, files, hash, maxBytes)) {
          temporary = undefined;
          report("not-recorded", "document-byte-limit", key);
          return "oversized";
        }
        register(reads);
        fs.renameSync(temporary, targetBodies);
        temporary = path.join(directory, `${key}.${staging}.tmp`);
        fs.writeFileSync(temporary, text, { flag: "wx" });
        fs.renameSync(temporary, targetFile);
        temporary = undefined;
      } finally {
        if (temporary !== undefined)
          try {
            fs.unlinkSync(temporary);
          } catch {
            /* Rename or later collection owns it. */
          }
      }
      try {
        options.onPublished?.(payload, hash);
      } catch {
        /* An unfinished backup still has its original job. */
      }
      report("recorded", undefined, key, files.length, 0);
      return true;
    }
    /**
     * Drive the publication of `result` to its end, reporting an IO failure as
     * refusal under the key it would be stored under. `"oversized"` is a
     * refusal for size alone, which leaves the build parkable.
     */
    const finish = (
      result: TtscBuildResult,
      steps: Generator<void | Promise<unknown>, boolean | "oversized">,
    ): boolean | "oversized" => {
      try {
        for (;;) {
          const next = steps.next();
          if (next.done === true) return next.value ?? false;
        }
      } catch {
        report(
          "not-recorded",
          "cache-publication-io-or-output-failure",
          keyOf(readNames(result)),
        );
        return false;
      }
    };
    /**
     * Hand `result`, whose outputs are under `props.emitDir`, to the caller
     * that runs the program first: it is stored while the program executes, and
     * parked when the program ends first. `state` is what completing it in
     * another process needs; a recorded result carries its observations already
     * and needs none.
     */
    const defer = (
      result: TtscBuildResult,
      record: (result: TtscBuildResult) => Generator<void, TtscBuildResult>,
      state: unknown,
      recorded: boolean,
      carried?: {
        /** The adopted parked directory, moved into the run beside its outputs. */
        directory: string;
        /** A job to write over the carried one; undefined keeps it. */
        job?: unknown;
        /** Native receipt proof for an adopted launcher directory. */
        launcherAdoption?: ParkRequest["launcherAdoption"];
        /** The park receipt this process saved before taking the directory. */
        receipt?: string;
        /** The carried directory's native identity when it was taken. */
        identity?: string;
        /** Preserve the original output evidence across repeated adoption. */
        outputStamp: string;
      },
      prior?: NonNullable<ParkRequest["replacement"]>["prior"],
      markerProofs?: RuntimeProjectMarker.Proofs,
      admission?: RuntimeBuildAdmission.Held,
    ): boolean => {
      // A caller can write a private output before the first step or park.
      // Preserve the original stamps through both paths (#3414).
      let initialStamp = carried?.outputStamp;
      if (initialStamp === undefined)
        try {
          initialStamp = captureOutputs(
            props.emitDir,
            outputGuard(props.emitDir, result, markerProofs),
          );
        } catch {
          // Still deliver a settled publication to the caller.
          admission?.release();
          report("not-recorded", "cache-publication-io-or-output-failure", key);
        }
      // A record step that finished before the program ended is kept: the
      // parked build then carries its observations, and the request that
      // adopts it replays them instead of hashing its inputs again.
      const steps = publication(result, props.emitDir, props.emitDir, record, {
        onRecorded: (completed) => {
          result = completed;
          recorded = true;
          state = undefined;
        },
        onPublished: (payload, hash) => {
          if (completion !== undefined && props.canChange !== undefined)
            saveCompletion(completion, payload, hash, props.canChange);
        },
        // An adopted build was proven by the lookup that adopted it.
        proven: carried !== undefined,
        parallel: markerProofs === undefined,
        markerProofs,
        outputStamp: initialStamp,
      });
      let settled = initialStamp === undefined;
      // Refused for its size only: finished stepping, but still parked when
      // the program ends (samchon/ttsc#2153).
      let parkable = false;
      // A publishing park-in process leaves the build to its run owner.
      // Only completing both renames changes that request's priority.
      const publishing =
        props.parkIn !== undefined && props.defer !== undefined;
      let receipt = carried?.receipt;
      let completion: ReturnType<typeof publicationReceipt>;
      // Close the suspended recorder or replay so its input session can end.
      // No later step can run after this transfer or cancellation (#3393).
      function stop(): void {
        settled = true;
        try {
          steps.return(false);
        } catch {
          // Cleanup failure cannot change the build or strand admission.
        }
      }
      // Internal parking holds admission through the move or receipt write.
      // Returning a plan directly transfers the move to another owner.
      function takeRequest(): ParkRequest | undefined {
        if (settled) return undefined;
        if (markerProofs !== undefined) {
          // A raw park cannot own a project marker. Finish the archive while
          // the emit is still available, losing only an oversized archive.
          settled = true;
          finish(result, steps);
          return undefined;
        }
        stop();
        if (!belongs()) return undefined;
        try {
          return plan(true);
        } catch {
          report("not-recorded", "cache-publication-io-or-output-failure", key);
          return undefined;
        }
      }
      const pending: Publication = {
        abandon: () => {
          if (!settled) stop();
          admission?.release();
        },
        step: () => {
          if (settled || parkable) return true;
          try {
            const next = steps.next();
            if (next.done === true) {
              if (next.value === "oversized") {
                // Not findable before it is parked, so a waiting run builds
                // instead of waiting for the program to end.
                admission?.release();
                return (parkable = true);
              }
              if (next.value === true && receipt !== undefined) {
                try {
                  if (props.canChange === undefined) fs.unlinkSync(receipt);
                  else if (carried !== undefined)
                    markPublished(
                      carried.directory,
                      carried.launcherAdoption?.carriedIdentity ??
                        carried.identity,
                      props.canChange,
                    );
                } catch {
                  /* An unchanged receipt still preserves the build. */
                }
              }
              admission?.release();
              return (settled = true);
            }
            return next.value instanceof Promise
              ? next.value.then(
                  () => undefined,
                  () => undefined,
                )
              : false;
          } catch {
            report(
              "not-recorded",
              "cache-publication-io-or-output-failure",
              keyOf(readNames(result)),
            );
            admission?.release();
            return (settled = true);
          }
        },
        request: () => {
          try {
            return takeRequest();
          } finally {
            admission?.release();
          }
        },
        park() {
          if (publishing) {
            // The saved request already leaves the build to the run owner.
            pending.abandon();
            return;
          }
          try {
            const request = takeRequest();
            if (
              request !== undefined &&
              !park(request, props.runDir, directory, props.canChange)
            )
              report(
                "not-recorded",
                "cache-publication-io-or-output-failure",
                keyOf(readNames(result)),
              );
          } finally {
            // Parked, the build is findable by the runs that waited for it.
            admission?.release();
          }
        },
      };
      /**
       * Whether a fresh build may be parked under its request. The replay that
       * proves it later reads sources and configs, not what the request's name
       * holds, so parking asks for the name as publication does. The request
       * that adopted a carried build has proven it.
       */
      function belongs(): boolean {
        if (carried !== undefined) return true;
        let named = false;
        try {
          named = current();
        } catch {
          /* A request that cannot be named again owns no build. */
        }
        if (!named)
          report(
            "not-recorded",
            "inputs-changed",
            keyOf(readNames(result)),
            undefined,
            undefined,
            "build request changed",
          );
        return named;
      }
      /** What parking this build moves, as it stands now. */
      function plan(parking: boolean): ParkRequest {
        // Parked under the values of the variables it read and registered
        // now, so a request with other values neither finds nor discards it.
        const reads = readNames(result);
        const key = keyOf(reads);
        register(reads);
        const parked = parkDestination(key);
        const sameVariant = prior?.filter(
          (candidate) =>
            path.dirname(candidate.directory) === path.dirname(parked),
        );
        const outputIdentity =
          sameVariant === undefined ? undefined : parkedIdentity(props.emitDir);
        const requestPlan =
          carried !== undefined
            ? {
                outputs: props.emitDir,
                parked,
                carried: carried.directory,
                job: carried.job,
              }
            : {
                outputs: props.emitDir,
                parked,
                replacement:
                  outputIdentity === undefined || sameVariant === undefined
                    ? undefined
                    : { outputIdentity, prior: sameVariant },
                job: sealJob({
                  format: PARKED_FORMAT,
                  identity,
                  emitDir: props.emitDir,
                  outputStamp: initialStamp,
                  result,
                  recorded,
                  state,
                }),
              };
        if (parking) report("parked", undefined, key);
        return requestPlan;
      }
      // The recipient owns the lock only once it accepts the publication.
      // Adoption and a fresh build can both reach this transfer (#3239).
      const transfer = (): boolean => {
        try {
          props.defer!(pending);
        } catch (error) {
          pending.abandon();
          throw error;
        }
        return true;
      };
      if (settled) return props.defer !== undefined && transfer();
      if (props.parkIn === undefined) return transfer();
      if (publishing && markerProofs === undefined) {
        // A fresh prebuild has no carried directory to mark. Keep its
        // receipt intact across interruption and signal completion beside
        // it only after publication (#3538).
        if (carried === undefined && belongs())
          try {
            const request = plan(false);
            receipt = saveParkRequest(props.parkIn, request, props.canChange);
            if (props.canChange !== undefined && receipt !== undefined)
              completion = publicationReceipt(props.parkIn, request);
          } catch {
            /* Stopped before it is stored, this build is lost to later runs. */
          }
        return transfer();
      }
      try {
        // The launcher parks this build only when its program ends. A run
        // waiting for it would wait that long, so it is published now.
        if (markerProofs !== undefined || admission?.waited() === true) {
          const stored = finish(
            result,
            markerProofs !== undefined
              ? steps
              : publication(result, props.emitDir, props.emitDir, record, {
                  proven: carried !== undefined,
                  outputStamp: initialStamp,
                }),
          );
          // An oversized build without a project marker is saved for
          // parking like an unpublished one.
          if (stored !== "oversized" || markerProofs !== undefined)
            return stored === true;
        }
        try {
          const request = takeRequest();
          if (request === undefined) return false;
          if (
            saveParkRequest(props.parkIn, request, props.canChange) !==
            undefined
          ) {
            props.onParkRequest?.();
            return true;
          }
        } catch {
          /* The caller can still serve its private output. */
        }
        report(
          "not-recorded",
          "cache-publication-io-or-output-failure",
          keyOf(readNames(result)),
        );
        return false;
      } finally {
        admission?.release();
      }
    };
    /** Remove one completed park by a rename into the store's trash. */
    const discard = (parked: string): void => {
      if (
        canMoveTree(parked, props.canChange) &&
        !RuntimeTrash.retire(parked, directory, props.canChange)
      )
        try {
          if (canMoveTree(parked, props.canChange))
            fs.rmSync(parked, { force: true, recursive: true });
        } catch {
          /* Collection owns what cannot be removed now. */
        }
    };
    /** The parked builds under `key`, newest first. */
    const parkedBuilds = (key: string): string[] => {
      const root = documentOf(key).parked;
      if (props.canChange?.(root) === false) return [];
      try {
        return fs
          .readdirSync(root)
          .sort()
          .reverse()
          .map((name) => path.join(root, name))
          .filter((parked) => props.canChange?.(parked) !== false);
      } catch {
        return [];
      }
    };
    // A parked build of this request is proven now, when it is needed. A
    // caller that runs the program takes its outputs by one rename, as a fresh
    // build would have left them, and stores or parks them again; another
    // caller publishes it. Both cost less than compiling again. A parked build
    // whose inputs have moved since is refused like any other and kept, as a
    // refused record is, since its inputs can return to what it was built
    // from; one older than a build this request adopted or built since goes.
    // Each candidate key holds the builds of other values apart, so a request
    // only meets the parked builds of its own values.
    let hasPublishedFallback = false;
    let inspectedParks: Set<string> | undefined;
    // A fresh park writes its job before moving the outputs. A reader that
    // gets there first must neither discard it nor count it as tried. Even
    // after a successful build or adoption, the other producer can still
    // own its last rename (#3470, #3520).
    const arrived = (parked: string): boolean => {
      try {
        return (
          fs.lstatSync(parked).isDirectory() &&
          fs.lstatSync(path.join(parked, "outputs")).isDirectory()
        );
      } catch {
        return false;
      }
    };
    /** Old empty markers and damaged proofs leave the original job intact. */
    const recordedResult = (
      job: NonNullable<ReturnType<typeof unsealJob>>,
      parked: string,
      key: string,
      marker: fs.Stats | undefined,
    ): StoredBuildResult | undefined => {
      if (job.recorded) return job.result;
      if (!marker?.isFile() || marker.size === 0 || marker.size > maxBytes)
        return undefined;
      const outputIdentity = parkedIdentity(path.join(parked, "outputs"));
      if (outputIdentity === undefined) return undefined;
      try {
        documentReads++;
        const { entry } = parseRecord(
          fs.readFileSync(path.join(parked, PUBLISHED_FALLBACK), "utf8"),
          { checksum: job.checksum, outputIdentity },
        );
        if (
          entry.identity === job.identity &&
          entry.emitDir === job.emitDir &&
          validResult(entry.result, true) &&
          entry.result.compilerObservations !== undefined &&
          parkedJobKey({ ...job, result: entry.result }) === key &&
          storable(entry.result)
        )
          // The public payload omits the parked producer's output listing.
          return { ...job.result, ...entry.result };
      } catch {
        /* The sealed job still has its producer's original state. */
      }
      return undefined;
    };
    const tryParked = (fallbackOnly: boolean): TtscBuildResult | undefined => {
      if (props.recordParked === undefined) return undefined;
      let adopted: TtscBuildResult | undefined;
      let carried: Parameters<typeof defer>[4];
      let receiptRefused = false;
      for (const candidate of candidates) {
        if (adopted !== undefined || receiptRefused) break;
        const { key } = candidate;
        let published = false;
        for (const parked of parkedBuilds(key)) {
          if (adopted !== undefined || published) {
            if (props.canChange !== undefined) break;
            if (arrived(parked)) discard(parked);
            continue;
          }
          let marker: fs.Stats | undefined;
          if (props.canChange !== undefined)
            try {
              marker = fs.lstatSync(path.join(parked, PUBLISHED_FALLBACK), {
                throwIfNoEntry: false,
              });
            } catch {
              continue;
            }
          const publishedFallback = marker?.isFile() === true;
          if (publishedFallback) hasPublishedFallback = true;
          if (publishedFallback !== fallbackOnly || !arrived(parked)) continue;
          if (!waited) (inspectedParks ??= new Set()).add(parked);
          const backup =
            inline &&
            props.canChange !== undefined &&
            isParkedAddress(directory, parked)
              ? parkedCandidateIdentity(parked)
              : undefined;
          const job = (() => {
            try {
              const jobFile = path.join(parked, "job.json");
              const stat = fs.lstatSync(jobFile, { bigint: true });
              if (!stat.isFile()) return undefined;
              return readJob(jobFile, stat);
            } catch {
              return undefined;
            }
          })();
          if (job === undefined) {
            // Torn, or left by a format or request this one cannot prove.
            if (props.canChange === undefined) discard(parked);
            continue;
          }
          try {
            const outputs = path.join(parked, "outputs");
            if (props.canChange !== undefined && parkedJobKey(job) !== key)
              continue;
            // Deferred adoption checks the tree and its output stamp together
            // in parkedFiles after replay. Inline publication never moves it.
            if (inline && !canMoveTree(parked, props.canChange)) continue;
            const recorded = recordedResult(job, parked, key, marker);
            const stored = withValues(recorded ?? job.result);
            if (stored === undefined) {
              report(
                "miss",
                "parked-input-proof-failed",
                key,
                undefined,
                undefined,
                "unproved runtime cache document",
              );
              continue;
            }
            const complete = (): TtscBuildResult =>
              recorded === undefined
                ? props.recordParked!(stored, job.state)
                : stored;
            if (inline) {
              // An oversized build stays parked for the runs that adopt it.
              published =
                finish(
                  stored,
                  publication(
                    stored,
                    job.emitDir,
                    outputs,
                    () => lift(complete()),
                    {
                      outputStamp: job.outputStamp,
                      onPublished: (payload, hash) => {
                        if (
                          props.canChange !== undefined &&
                          (!fallbackOnly || recorded === undefined)
                        )
                          markPublished(
                            parked,
                            backup,
                            props.canChange,
                            parkedCandidateIdentity,
                            recorded === undefined
                              ? { checksum: job.checksum, payload, hash }
                              : undefined,
                          );
                      },
                    },
                  ),
                ) === true;
              // Managed readers retain the parked output because the two
              // public files can be torn by another publisher.
              if (published && props.canChange === undefined) discard(parked);
              if (published && fallbackOnly) {
                const restored = lookup(candidate);
                if (restored !== "missing" && restored !== undefined)
                  return restored;
              }
              continue;
            }
            const result = complete();
            const refused = unrestorable(result, job.emitDir);
            if (refused !== undefined) {
              report(
                "miss",
                "parked-input-proof-failed",
                key,
                undefined,
                undefined,
                refused,
              );
              continue;
            }
            // The run's output directory is empty until a build fills it. The
            // parked directory moves into the run whole, its outputs take the
            // output directory's place, and parking again moves both back
            // without rewriting the job, unless this adoption recorded the
            // observations it lacked. Each attempt owns a separate carried
            // path, so a lost claim cannot recover a later attempt's outputs.
            const moved = `${props.emitDir}.parked-${crypto.randomUUID()}`;
            const carry = {
              directory: moved,
              outputStamp: job.outputStamp,
              job:
                recorded !== undefined
                  ? undefined
                  : sealJob({
                      format: PARKED_FORMAT,
                      identity: job.identity,
                      emitDir: job.emitDir,
                      outputStamp: job.outputStamp,
                      result,
                      recorded: true,
                    }),
            };
            let launcherAdoption: ParkRequest["launcherAdoption"];
            let receipt: string | undefined;
            // Registration also adopts entry outputs under fs. Its saved
            // receipt must prove both native directories on replay (#3513).
            if (requiresParkReceipt && isEntry(parkReceiptRun, props.emitDir)) {
              if (!isParkedAddress(directory, parked)) continue;
              const carriedIdentity = parkedIdentity(parked);
              const outputIdentity = parkedIdentity(outputs);
              if (carriedIdentity === undefined || outputIdentity === undefined)
                continue;
              launcherAdoption = { key, carriedIdentity, outputIdentity };
            }
            if (parkReceiptRun !== undefined) {
              // If this process is stopped after taking the directory, the
              // run owner must be able to return it even before outputs move.
              let saved = false;
              try {
                receipt = saveParkRequest(
                  parkReceiptRun,
                  {
                    outputs: props.emitDir,
                    parked: parkDestination(key),
                    carried: moved,
                    job: carry.job,
                    launcherAdoption,
                  },
                  props.canChange,
                );
                saved = receipt !== undefined;
              } catch {
                /* An unreadable receipt directory must leave the build parked. */
              }
              if (!saved) {
                if (!requiresParkReceipt) continue;
                receiptRefused = true;
                break;
              }
            }
            if (
              props.canChange?.(moved) === false ||
              props.canChange?.(props.emitDir) === false ||
              (props.canChange !== undefined &&
                fs.lstatSync(moved, { throwIfNoEntry: false }) !== undefined) ||
              (launcherAdoption !== undefined &&
                (parkedIdentity(parked) !== launcherAdoption.carriedIdentity ||
                  parkedIdentity(outputs) !== launcherAdoption.outputIdentity))
            )
              continue;
            const relocated = relocate(
              result,
              job.emitDir,
              props.emitDir,
              parkedFiles(parked, job.outputStamp, props.canChange),
            );
            fs.rmdirSync(props.emitDir);
            fs.renameSync(parked, moved);
            fs.renameSync(path.join(moved, "outputs"), props.emitDir);
            carried = {
              ...carry,
              launcherAdoption,
              receipt,
              identity: parkedIdentity(moved),
            };
            adopted = relocated;
            report("reused", "parked", key);
            if (props.parkIn !== undefined) report("parked", undefined, key);
          } catch {
            /* Taken by a concurrent run, or unreadable: this run builds. */
            if (props.canChange?.(props.emitDir) !== false)
              fs.mkdirSync(props.emitDir, { recursive: true });
          }
        }
      }
      if (receiptRefused) {
        documents?.clear();
        return props.build();
      }
      if (adopted !== undefined) {
        // The deferred publication must not retain documents it never reads.
        documents?.clear();
        // The adopted build left the store; a run that misses it meanwhile
        // waits until it is stored or parked again rather than compiling.
        if (props.parkIn === undefined || props.defer !== undefined)
          defer(
            adopted,
            lift,
            undefined,
            true,
            carried,
            undefined,
            undefined,
            RuntimeBuildAdmission.tryEnter(lockDir, props.canChange),
          );
        return adopted;
      }
      return undefined;
    };
    const freshParked = tryParked(false);
    if (freshParked !== undefined) return freshParked;
    // Unpublished work may be newer than the record. Completed publications
    // keep a managed backup in case either half of the archive is torn.
    let missing = true;
    for (const candidate of candidates) {
      const reused = lookup(candidate);
      if (reused === "missing") continue;
      missing = false;
      if (reused !== undefined) return reused;
    }
    if (hasPublishedFallback) {
      const fallback = tryParked(true);
      if (fallback !== undefined) return fallback;
    }
    if (missing) report("miss", "document-missing", key);
    // A producer commits by renaming the record last. Its replacement, even
    // after a stale hit, warrants one retry through the proofs (#3427, #3470).
    // Never read a refused record's bundle to detect a publication (#3329).
    const changed = (file: string, before?: string): boolean => {
      try {
        const stat = fs.lstatSync(file, {
          bigint: true,
          throwIfNoEntry: false,
        });
        return stat?.isFile() === true && (!before || stamp(stat) !== before);
      } catch {
        return false;
      }
    };
    // Managed replacement needs the same listing to remember the previous
    // parks. Capture only those present before the build starts.
    const previousParked =
      props.canChange === undefined || inline
        ? undefined
        : new Array<{ directory: string; identity: string }>();
    const inspectAtAdmission = (recheck: boolean): boolean => {
      if (!recheck && previousParked === undefined) return false;
      if (props.canChange?.(directory) === false) return false;
      const checkParks = recheck && props.recordParked !== undefined;
      for (const candidate of candidates) {
        if (
          recheck &&
          changed(documentOf(candidate.key).file, candidate.refused)
        )
          return true;
        if (!checkParks && previousParked === undefined) continue;
        for (const park of parkedBuilds(candidate.key)) {
          if (checkParks && !inspectedParks?.has(park) && arrived(park))
            return true;
          if (previousParked === undefined) continue;
          const identity = parkedCandidateIdentity(park);
          if (identity !== undefined)
            previousParked.push({ directory: park, identity });
        }
      }
      // A producer that read a new variable set published under a key the
      // initial lookup could not name. A repaired registration can also
      // reveal a key, but a valid set's name already identifies its contents.
      if (!recheck || props.canChange?.(sets) === false) return false;
      try {
        const names = fs.readdirSync(sets);
        if (names.length === 0) return false;
        const known = new Set(candidates.map((candidate) => candidate.set));
        return names.some((name) => {
          if (!name.endsWith(".json")) return false;
          const file = path.join(sets, name);
          return !known.has(file) && changed(file, damagedSets?.get(file));
        });
      } catch {
        return false;
      }
    };
    // One run produces a request at a time. A run that missed while another
    // produced it looks again once that build is stored or parked. A run that
    // waited and still misses has nothing to wait for: the build was not
    // stored, or stored for other variable values. It takes the request only
    // when it is free and otherwise builds at once, so runs that waited
    // together build together instead of one after another.
    const admission = waited
      ? RuntimeBuildAdmission.tryEnter(lockDir, props.canChange)
      : RuntimeBuildAdmission.enter(lockDir, props.canChange);
    if (admission === "retry") {
      documents?.clear();
      report("waited", undefined, key);
      return serve(props, true);
    }
    let handed = false;
    try {
      if (inspectAtAdmission(!waited && admission !== undefined)) {
        // Follow the same single retry as a waiter. A parked build may need
        // to acquire the request for its own deferred publication.
        admission?.release();
        documents?.clear();
        return serve(props, true);
      }
      const findIncrementalEmitSeed = ():
        | RuntimeIncrementalState.EmitSeed
        | undefined => {
        if (
          props.canChange !== undefined &&
          !canMoveTree(props.emitDir, props.canChange)
        )
          return undefined;
        // Try parked builds first. A producer may still be moving its
        // outputs, so check for them before reading the job (#3534).
        for (const candidate of candidates) {
          for (const parked of parkedBuilds(candidate.key)) {
            if (!arrived(parked)) continue;
            try {
              const jobFile = path.join(parked, "job.json");
              const stat = fs.lstatSync(jobFile, { bigint: true });
              if (
                !stat.isFile() ||
                stat.isSymbolicLink() ||
                stat.size > maxBytes
              )
                continue;
              const job = readJob(jobFile, stat);
              if (job === undefined || job.result.emittedSources === undefined)
                continue;
              const relocated = relocate(
                job.result,
                job.emitDir,
                props.emitDir,
                parkedFiles(parked, job.outputStamp, props.canChange),
              );
              const seeded = RuntimeIncrementalState.seedEmitDir({
                targetEmitDir: props.emitDir,
                sourceEmitDir: job.emitDir,
                relocatedEmittedSources: relocated.emittedSources ?? {},
                fromDirectory: path.join(parked, "outputs"),
              });
              if (seeded !== undefined) return seeded;
            } catch {
              /* Try next parked candidate. */
            }
          }
        }
        // Then try verified stored record + bundle pairs.
        for (const candidate of candidates) {
          try {
            const { file, bodies } = documentOf(candidate.key);
            if (props.canChange?.(directory) === false) continue;
            const stat = fs.lstatSync(file, { bigint: true });
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes)
              continue;
            const { record, entry } = readDocument(file, stat, parseRecord);
            if (props.canChange !== undefined && !fs.lstatSync(bodies).isFile())
              continue;
            if (
              !answers(entry) ||
              entry.result.checkFailed === true ||
              entry.result.emittedSources === undefined
            )
              continue;
            const relocated = relocate(
              entry.result,
              entry.emitDir,
              props.emitDir,
            );
            const seeded = RuntimeIncrementalState.seedEmitDir({
              targetEmitDir: props.emitDir,
              sourceEmitDir: entry.emitDir,
              relocatedEmittedSources: relocated.emittedSources ?? {},
              fromBundle: { file: bodies, annex: record.hash },
            });
            if (seeded !== undefined) return seeded;
          } catch {
            /* Try next stored candidate. */
          }
        }
        return undefined;
      };
      const useIncremental =
        props.incremental === "check" || props.incremental === true;
      let checkSession: RuntimeIncrementalState.CheckSession | undefined;
      let seededEmit: RuntimeIncrementalState.EmitSeed | undefined;
      let result: TtscBuildResult;
      let keep: boolean;
      try {
        let incremental: Parameters<RunRequest["build"]>[0];
        if (useIncremental) {
          const candidateKeys = candidates.map((entry) => entry.key);
          incremental = {
            // Opened only by a check host that accepts the state.
            checkDir: () =>
              (checkSession ??= RuntimeIncrementalState.prepareCheckSession({
                directory,
                key,
                candidateKeys,
                identity,
                projectRoot: props.projectRoot ?? path.dirname(props.emitDir),
                additionalProjectRoots: props.additionalProjectRoots,
                runDir: props.runDir,
                canChange: props.canChange,
              }))?.dir,
          };
          if (documents !== undefined) {
            incremental.incrementalEmit = true;
            incremental.seedEmit = () => {
              seededEmit = findIncrementalEmitSeed();
              documents.clear();
              return seededEmit;
            };
            incremental.seedCheckOnly = () =>
              RuntimeIncrementalState.seedCheckOnlyBuildInfo({
                directory,
                key,
                candidateKeys,
                identity,
                targetDir: props.emitDir,
                canChange: props.canChange,
              });
          }
        }
        result = props.build(incremental);
        keep = storable(result);
        if (checkSession !== undefined || (useIncremental && !keep)) {
          // Only the completed producer knows which environment it read.
          // A thrown build has no variant and cannot replace a candidate.
          const names = readNames(result);
          const inputs = result.environmentInputs;
          const target = environmentKey(
            identity,
            names.map((name) => [
              name,
              EnvironmentInputDigests.digest(inputs?.[name] ?? null),
            ]),
          );
          const saved = checkSession?.persist(target);
          const standalone =
            !keep &&
            RuntimeIncrementalState.persistCheckBuildInfo({
              directory,
              key: target,
              identity,
              sourceBuildInfoFile: path.join(
                props.emitDir,
                RuntimeIncrementalState.BUILD_INFO_FILENAME,
              ),
              sourceDir: props.emitDir,
              canChange: props.canChange,
            });
          if (saved || standalone)
            try {
              register(names);
            } catch {
              /* A refused registration cannot change the producer's answer. */
            }
        }
      } finally {
        documents?.clear();
        checkSession?.cleanup();
      }
      if (!keep) {
        if (seededEmit !== undefined)
          RuntimeIncrementalState.clearSeededFiles(
            props.emitDir,
            seededEmit.seededFiles,
          );
        report("not-recorded", "producer-failed", key);
        return result;
      }
      // Lookup tries every registered environment read set. A fresh emit
      // replaces only its own set and values (#3520). Failed checks replace
      // no emit (#3516). System stores wait for the replacement to park.
      if (props.canChange === undefined && !result.checkFailed)
        for (const parked of parkedBuilds(keyOf(readNames(result))))
          if (arrived(parked)) discard(parked);
      const record =
        props.recordSteps ??
        ((fresh: TtscBuildResult) => lift(props.record?.(fresh) ?? fresh));
      const markerProofs =
        props.canChange === undefined || result.emittedSources === undefined
          ? undefined
          : RuntimeProjectMarker.capture(props.emitDir, result.emittedSources);
      // A rejected dependency has no execution window for deferred work.
      if (result.checkFailed || inline) {
        finish(
          result,
          publication(result, props.emitDir, props.emitDir, record, {
            markerProofs,
          }),
        );
        return result;
      }
      // What parking needs is taken now, before a step consumes it.
      const parkedState = props.parked?.();
      // The publication releases the lock once the build is findable.
      defer(
        result,
        record,
        parkedState,
        false,
        undefined,
        previousParked,
        markerProofs,
        admission,
      );
      handed = true;
      return result;
    } finally {
      if (!handed) admission?.release();
    }
  }

  /**
   * A fresh build's publication, handed to a caller that runs the program first
   * (`run`'s `defer`).
   *
   * @evidence contracts/common.md#principled-implementation Steps run the same proof, read and write as an inline publication; parking keeps the unrecorded result, its outputs and the proof state for a later request instead of dropping the work.
   * @evidence contracts/common.md#clear-and-simple-design The caller advances, parks or abandons the publication according to whether the program runs, ended or failed to start.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A step never publishes before the build's proof holds, and parking never claims a record.
   * @evidence contracts/common.md#meaningful-documentation Members state when to call them and what they do with the outputs.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The interface performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The interface runs no algorithm; run states the steps.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface grants no reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Before removing outputs the caller must await outstanding reads and finish, park or abandon each publication.
   */
  export interface Publication {
    /**
     * Release admission without moving outputs after a failed preparation or
     * launch. Await any read returned by step first. Repeated calls are safe.
     *
     * @evidence contracts/common.md#principled-implementation The release retires only the held generation and prevents later steps or parking.
     * @evidence contracts/common.md#clear-and-simple-design The caller needs no access to the lock or its generation.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Abandonment neither certifies nor publishes the outputs.
     * @evidence contracts/common.md#meaningful-documentation States the join requirement and idempotence.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The admission owner handles native locks.
     * @evidence contracts/performance.md#efficient-algorithms Closing the suspended generator runs its session cleanup once. Lock retirement belongs to the admission owner.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work An abandoned build supplies no new answer.
     * @evidence contracts/performance.md#bound-retention-and-release-resources The admission leaves the process ledger. The caller still owns the run directory.
     */
    abandon(): void;

    /**
     * Run one bounded step: true once the publication finished, with or without
     * a record; false to be called again; or a promise of reads on the thread
     * pool to await before calling again.
     *
     * @evidence contracts/common.md#principled-implementation A step runs the next bounded part of the same proof, read and write an inline publication runs; true means a record was written or refused.
     * @evidence contracts/common.md#clear-and-simple-design Three results tell the caller whether to stop, call again or await reads first.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A failing step reports the refusal and finishes; it never writes a partial record.
     * @evidence contracts/common.md#meaningful-documentation The prose states each result's meaning.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature performs no native operation; run's publication does.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature runs no algorithm; run states the step sizes.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature grants no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The publication's owner holds it; run states what a step retains.
     */
    step(): boolean | Promise<void>;

    /**
     * Move the unfinished publication's outputs into the store by one rename,
     * with what publishing them still needs. Call after the program ended and
     * before the output directory is removed; a finished publication ignores
     * it.
     *
     * @evidence contracts/common.md#principled-implementation Parking takes the same plan as request and holds any remaining admission through the move.
     * @evidence contracts/common.md#clear-and-simple-design One call for a caller that owns the outputs itself.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed move reports the refusal; the outputs then go with their run.
     * @evidence contracts/common.md#meaningful-documentation The prose states when to call it.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature performs no native operation; park does.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature runs no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature grants no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The parked build's lifetime is the store's.
     */
    park(): void;

    /**
     * What {@link park} would do, for a process that cannot move the outputs
     * itself because others of its run may still read them; the run's owner
     * performs it with {@link park} once none does. Taking the plan ends the
     * publication and releases admission, so another producer may start before
     * the owner moves it. Undefined once the publication finished.
     *
     * @evidence contracts/common.md#principled-implementation The request carries exactly what park writes and moves, so performing it later in another process parks the same build.
     * @evidence contracts/common.md#clear-and-simple-design One serializable value separates deciding to park from moving the outputs.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A finished publication returns no new request. A managed run can retain a previously saved request for recovery.
     * @evidence contracts/common.md#meaningful-documentation The prose states the cross-process use and the end of the publication.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature runs no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature grants no reuse.
     * @evidence contracts/performance.md#bound-retention-and-release-resources Taking the plan ends any unfinished proof session and releases the admission even on refusal. The caller owns the returned value.
     */
    request(): ParkRequest | undefined;
  }

  /**
   * One parked build to move into the store: the output directory, the
   * directory it becomes part of, and the job that publishing it needs.
   *
   * @evidence contracts/common.md#principled-implementation Plain JSON fields, so a request crosses processes as a file.
   * @evidence contracts/common.md#clear-and-simple-design The plan names the move and its job, with optional native identities for retiring earlier parked builds after a guarded replacement.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The job is opaque here; only the store reads it back.
   * @evidence contracts/common.md#meaningful-documentation Members state their role.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A data shape performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A data shape runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A data shape grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A data shape holds no resource.
   */
  export interface ParkRequest {
    /** The build's output directory, moved whole. */
    outputs: string;

    /** The parked build's directory in the store. */
    parked: string;

    /**
     * Fresh system replacement and the previously observed candidates it may
     * retire.
     */
    replacement?: {
      outputIdentity: string;
      prior: readonly { directory: string; identity: string }[];
    };

    /**
     * An adopted parked directory carried in the run, holding its job; it moves
     * back whole. Undefined for a fresh build.
     */
    carried?: string;

    /** Native ownership and exact variant of an interrupted launcher adoption. */
    launcherAdoption?: {
      key: string;
      carriedIdentity: string;
      outputIdentity: string;
    };

    /**
     * What publishing the parked build needs, written beside the outputs, or
     * undefined to keep the carried directory's job.
     */
    job?: unknown;
  }

  /**
   * Directory of a ttsx run where its processes leave park requests
   * ({@link Publication.request}) for the launcher.
   */
  const PARKS_DIRNAME = "parks";
  const COMPLETION_SUFFIX = ".published";

  // A fresh worker and its launcher share only the saved request. Tie the
  // completion to its exact destination, output directory and sealed job.
  function publicationReceipt(runDir: string, request: ParkRequest) {
    const job = request.job;
    if (
      request.replacement === undefined ||
      typeof job !== "object" ||
      job === null ||
      !("checksum" in job) ||
      typeof job.checksum !== "string"
    )
      return undefined;
    const key = digest(
      JSON.stringify([
        request.parked,
        request.replacement.outputIdentity,
        job.checksum,
      ]),
    );
    return {
      file: path.join(runDir, PARKS_DIRNAME, key + COMPLETION_SUFFIX),
      checksum: job.checksum,
      outputIdentity: request.replacement.outputIdentity,
    };
  }

  /** Persist a move before adoption can take output out of the store. */
  function saveParkRequest(
    runDir: string,
    request: ParkRequest,
    canChange?: (directory: string) => boolean,
  ): string | undefined {
    const parks = path.join(runDir, PARKS_DIRNAME);
    if (canChange?.(parks) === false) return undefined;
    fs.mkdirSync(parks, { recursive: true });
    // The owner reads requests only after this process stops. A torn write
    // leaves the store untouched because adoption requires this write first.
    const file = path.join(parks, `${process.pid}-${crypto.randomUUID()}.json`);
    fs.writeFileSync(file, JSON.stringify(request), { flag: "wx" });
    return file;
  }

  /**
   * Create the store directory a build writes into, which no build may have
   * created yet: the publications and the pretrace markers both live there. A
   * system cache's run guard must admit it first, and a link in its place
   * refuses it.
   *
   * @param directory The build's selected persistent store.
   * @param canChange Current project and path ownership for a system cache.
   * @returns `"ready"`, or why the directory cannot be written.
   * @evidence contracts/common.md#principled-implementation The guard is consulted before the directory is created, and the created directory's own entry is checked for a link.
   * @evidence contracts/common.md#clear-and-simple-design Publication and the pretrace marker share one preparation rule.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused or aliased directory is reported to the caller rather than written through.
   * @evidence contracts/common.md#meaningful-documentation The prose names both writers, the guard and the link refusal.
   * @evidence contracts/portability.md#os-neutral-implementation Native recursive mkdir and lstat, which reports a Windows junction as a link.
   * @evidence contracts/performance.md#efficient-algorithms One guard call, one recursive mkdir and one lstat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The store can change between builds.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function prepareDirectory(
    directory: string,
    canChange?: (directory: string) => boolean,
  ): "ready" | "refused" | "aliased" {
    if (canChange?.(directory) === false) return "refused";
    fs.mkdirSync(directory, { recursive: true });
    return fs.lstatSync(directory).isSymbolicLink() ? "aliased" : "ready";
  }

  /**
   * Leave the marker that sends the next build of one identity to trace its
   * resolution before compiling, because an input of this build lies on a
   * device no clock reference covers. A location that refuses the marker is
   * reported through the cache explanation.
   *
   * @param marker The marker path inside the build's store.
   * @param canChange Current project and path ownership for a system cache.
   * @param project The selected project configuration, for the explanation.
   * @returns Why the marker could not be left, or undefined.
   * @evidence contracts/common.md#principled-implementation The store is prepared under the same guard publication uses, and an exclusive create never writes through an existing entry.
   * @evidence contracts/common.md#clear-and-simple-design One writer serves every unreferenced trace proof.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused, aliased or failing location is reported, never silently lost.
   * @evidence contracts/common.md#meaningful-documentation The prose states why the marker exists and how a refusal surfaces.
   * @evidence contracts/portability.md#os-neutral-implementation Native exclusive create; an existing marker is the same outcome as a new one.
   * @evidence contracts/performance.md#efficient-algorithms One directory preparation and one empty-file create.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A marker is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources An empty file per identity persists in the store alongside its publications.
   */
  export function markPretrace(
    marker: string,
    canChange: ((directory: string) => boolean) | undefined,
    project: string,
  ): string | undefined {
    let reason: string | undefined;
    let detail: string | undefined;
    try {
      const prepared = prepareDirectory(path.dirname(marker), canChange);
      if (prepared === "ready")
        try {
          fs.writeFileSync(marker, "", { flag: "wx" });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      else
        reason =
          prepared === "refused"
            ? "pretrace-marker-refused"
            : "aliased-cache-directory";
    } catch (error) {
      reason = "pretrace-marker-unwritable";
      detail = error instanceof Error ? error.message : String(error);
    }
    if (reason !== undefined)
      RuntimeBuildExplanation.report({
        outcome: "not-recorded",
        reason,
        ...(detail === undefined ? {} : { detail }),
        project,
      });
    return reason;
  }

  /**
   * Park a discarded project emit during registration, or all remaining
   * requests after the last reader exits.
   *
   * @param discarded Only move this unused project output while the host runs.
   * @param runDir The run's directory.
   * @param store The run's qualified persistent build store.
   * @param canChange Current project and path ownership for a system cache.
   * @evidence contracts/common.md#principled-implementation A system request may move this run's dependency generation or an entry output with matching directory identity and variant. Fresh entries need the producer job naming that output. Adoption also checks the carried directory and its original job.
   * @evidence contracts/common.md#clear-and-simple-design One listing and one park per request.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A malformed request is skipped; its outputs go with the run.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call it.
   * @evidence contracts/portability.md#os-neutral-implementation Native readdir and read.
   * @evidence contracts/performance.md#efficient-algorithms Each receipt needs one JSON read and one park. The listing skips completion records and their staging files. Parking moves a matching completion without opening it.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Parking is an effect.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function parkRequested(
    runDir: string,
    store?: string,
    canChange?: (directory: string) => boolean,
    discarded?: string,
  ): void {
    const parks = path.join(runDir, PARKS_DIRNAME);
    if (canChange?.(parks) === false) return;
    let names: string[];
    try {
      names = fs.readdirSync(parks);
    } catch {
      return;
    }
    for (const name of names)
      try {
        if (name.endsWith(COMPLETION_SUFFIX)) continue;
        const file = path.join(parks, name);
        if (canChange !== undefined && !fs.lstatSync(file).isFile()) continue;
        const request = JSON.parse(
          fs.readFileSync(file, "utf8"),
        ) as Partial<ParkRequest>;
        if (
          typeof request.outputs === "string" &&
          typeof request.parked === "string" &&
          path.isAbsolute(request.outputs) &&
          path.isAbsolute(request.parked) &&
          (discarded === undefined || request.outputs === discarded)
        ) {
          const moved = park(
            request as ParkRequest,
            runDir,
            store,
            canChange,
            true,
          );
          if (moved && discarded !== undefined) fs.unlinkSync(file);
        }
      } catch {
        /* A torn request leaves its outputs to the run. */
      }
  }

  /**
   * Perform a park request. A fresh build reserves a new directory and moves
   * its outputs beside its job. An adopted build already carries a job and
   * moves back to the store whole. A replay leaves an occupied address alone. A
   * completed prebuild's receipt marks its fresh copy for recovery before
   * readers can see the outputs.
   *
   * @param request A request from {@link Publication.request}.
   * @param runDir The build's owning run for a system cache.
   * @param store The build's selected persistent store.
   * @param canChange Current project and path ownership for a system cache.
   * @param recorded Whether the request came from a process's saved plan.
   * @returns Whether the build was parked.
   * @evidence contracts/common.md#principled-implementation Fresh parking writes the job before moving the outputs. A completion marker names the destination, native output directory and job checksum. Only the matching directory can transfer that priority. Earlier system candidates may retire only after the replacement's output stamps match and both jobs prove the same environment variant. Replay checks an already committed move the same way. Adoption recovery returns the carried directory whole.
   * @evidence contracts/common.md#clear-and-simple-design One function serves the launcher's own publication and requests left by its program's processes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed move reports false. Only a successful exclusive mkdir permits rollback. A managed store also checks the tree before removal. A refused or failed rollback leaves the partial directory for collection.
   * @evidence contracts/common.md#meaningful-documentation The prose states the order and the failure effect.
   * @evidence contracts/portability.md#os-neutral-implementation Native mkdir, write and rename within the cache root's volume.
   * @evidence contracts/performance.md#efficient-algorithms The publication uses a job write and bounded moves. Guarded pruning visits only captured candidates. The first surviving candidate requires one stamp per replacement file and one sort for the whole retirement.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Parking is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The parked directory lives in the store until a request adopts or discards it, or collection removes it.
   */
  export function park(
    request: ParkRequest,
    runDir?: string,
    store?: string,
    canChange?: (directory: string) => boolean,
    recorded = false,
  ): boolean {
    let created = false;
    try {
      const replacement =
        request.carried === undefined ? request.replacement : undefined;
      if (
        canChange !== undefined &&
        store !== undefined &&
        replacement !== undefined &&
        runDir !== undefined &&
        canChange(runDir) &&
        isFreshParkJob(request) &&
        parkedReplacementCommitted(request, store, canChange) &&
        ownsParkOutput(runDir, request, recorded)
      ) {
        retirePreviousParked(store, replacement.prior, canChange, request);
        return true;
      }
      if (
        canChange !== undefined &&
        !canPark(request, runDir, store, canChange, recorded)
      )
        return false;
      if (request.carried !== undefined) {
        if (
          canChange === undefined &&
          fs.lstatSync(request.parked, { throwIfNoEntry: false }) !== undefined
        )
          return false;
        // The adopted directory goes back whole; its job is rewritten only
        // when the adoption recorded what the job lacked.
        const outputs = path.join(request.carried, "outputs");
        if (fs.lstatSync(outputs, { throwIfNoEntry: false }) === undefined)
          fs.renameSync(request.outputs, outputs);
        if (request.job !== undefined) {
          const job = path.join(request.carried, "job.json");
          const text = JSON.stringify(request.job);
          if (canChange === undefined) fs.writeFileSync(job, text);
          else {
            const temporary = path.join(
              request.carried,
              crypto.randomUUID() + ".job.tmp",
            );
            const fd = fs.openSync(temporary, "wx");
            try {
              try {
                fs.writeFileSync(fd, text);
              } finally {
                fs.closeSync(fd);
              }
              fs.renameSync(temporary, job);
            } finally {
              if (canChange(request.carried))
                fs.rmSync(temporary, { force: true });
            }
          }
        }
        fs.mkdirSync(path.dirname(request.parked), { recursive: true });
        fs.renameSync(request.carried, request.parked);
        return true;
      }
      // A launcher can replay a receipt after the move but before cleanup.
      // Only the parent is shared. Never overwrite another job (#3469).
      fs.mkdirSync(path.dirname(request.parked), { recursive: true });
      fs.mkdirSync(request.parked);
      created = true;
      fs.writeFileSync(
        path.join(request.parked, "job.json"),
        JSON.stringify(request.job),
      );
      // Only this attempt owns the new directory. Install the marker before
      // making the backup available to readers.
      if (
        recorded &&
        canChange !== undefined &&
        runDir !== undefined &&
        replacement !== undefined
      )
        try {
          const completion = publicationReceipt(runDir, request);
          if (
            completion !== undefined &&
            canChange(path.dirname(completion.file)) &&
            fs
              .lstatSync(completion.file, { throwIfNoEntry: false })
              ?.isFile() &&
            parkedIdentity(request.outputs) === replacement.outputIdentity
          )
            fs.renameSync(
              completion.file,
              path.join(request.parked, PUBLISHED_FALLBACK),
            );
        } catch {
          /* Missing completion evidence leaves the build eligible. */
        }
      fs.renameSync(request.outputs, path.join(request.parked, "outputs"));
      if (
        canChange !== undefined &&
        store !== undefined &&
        replacement !== undefined &&
        parkedIdentity(path.join(request.parked, "outputs")) ===
          replacement.outputIdentity
      )
        retirePreviousParked(store, replacement.prior, canChange, request);
      return true;
    } catch {
      if (!created || !canMoveTree(request.parked, canChange)) return false;
      try {
        fs.rmSync(request.parked, { force: true, recursive: true });
      } catch {
        /* Collection owns what cannot be removed now. */
      }
      return false;
    }
  }

  /** Capture the native directory identity without following a link. */
  function parkedIdentity(directory: string): string | undefined {
    try {
      const entry = fs.lstatSync(directory, {
        bigint: true,
        throwIfNoEntry: false,
      });
      if (entry?.isDirectory() && entry.ino !== 0n)
        return entry.dev + ":" + entry.ino;
    } catch {
      /* No current identity can authorize retirement. */
    }
    return undefined;
  }

  /** Observe only a parked directory whose job and outputs have both arrived. */
  function parkedCandidateIdentity(directory: string): string | undefined {
    try {
      if (!fs.lstatSync(path.join(directory, "job.json")).isFile())
        return undefined;
      const container = parkedIdentity(directory);
      const outputs = parkedIdentity(path.join(directory, "outputs"));
      return container === undefined || outputs === undefined
        ? undefined
        : container + "/" + outputs;
    } catch {
      return undefined;
    }
  }

  /** Qualify the exact two-level parked address inside this store. */
  function isParkedAddress(store: string, directory: string): boolean {
    const parent = path.dirname(directory);
    return (
      path.dirname(parent) === store &&
      /^[0-9a-f]{64}\.pending$/.test(path.basename(parent)) &&
      /^\d+-\d+-[0-9a-f-]{36}$/.test(path.basename(directory))
    );
  }

  /** Let a replay finish retirement only after the exact output was installed. */
  function parkedReplacementCommitted(
    request: ParkRequest,
    store: string,
    canChange: (directory: string) => boolean,
  ): boolean {
    if (
      !isParkedAddress(store, request.parked) ||
      !canMoveTree(request.parked, canChange)
    )
      return false;
    const job = path.join(request.parked, "job.json");
    const outputs = path.join(request.parked, "outputs");
    return (
      typeof request.replacement?.outputIdentity === "string" &&
      parkedIdentity(outputs) === request.replacement.outputIdentity &&
      fs.lstatSync(job, { throwIfNoEntry: false })?.isFile() === true &&
      fs.readFileSync(job, "utf8") === JSON.stringify(request.job)
    );
  }

  /** Retire only the observed instances that still occupy their store addresses. */
  function retirePreviousParked(
    store: string,
    prior: NonNullable<ParkRequest["replacement"]>["prior"],
    canChange: (directory: string) => boolean,
    replacement: ParkRequest,
  ): void {
    if (!Array.isArray(prior) || prior.length === 0) return;
    const pending = path.dirname(replacement.parked);
    const job = unsealJob(replacement.job);
    if (job === undefined) return;
    const key = parkedJobKey(job);
    if (key === undefined || path.basename(pending) !== key + ".pending")
      return;
    let verified = false;
    for (const candidate of prior)
      try {
        if (
          typeof candidate?.directory !== "string" ||
          typeof candidate.identity !== "string" ||
          candidate.directory === replacement.parked ||
          path.dirname(candidate.directory) !== pending ||
          !isParkedAddress(store, candidate.directory) ||
          !canMoveTree(candidate.directory, canChange) ||
          parkedCandidateIdentity(candidate.directory) !== candidate.identity ||
          parkedJobKey(
            unsealJob(
              JSON.parse(
                fs.readFileSync(
                  path.join(candidate.directory, "job.json"),
                  "utf8",
                ),
              ),
            ),
          ) !== key
        )
          continue;
        // A request can outlive the output it described. A rename proves
        // the directory arrived but says nothing about its files (#3413).
        if (!verified) {
          try {
            const outputs = path.join(replacement.parked, "outputs");
            if (captureOutputs(outputs, canChange) !== job.outputStamp) return;
          } catch {
            return;
          }
          verified = true;
        }
        if (
          !RuntimeTrash.retire(candidate.directory, store, canChange) &&
          canMoveTree(candidate.directory, canChange) &&
          parkedCandidateIdentity(candidate.directory) === candidate.identity
        )
          fs.rmSync(candidate.directory, { force: true, recursive: true });
      } catch {
        /* A replacement has committed; legacy candidates can survive cleanup. */
      }
  }

  /**
   * Decode the outcome and its diagnostics before calling a producer or
   * delivering its answer. A failed check returns before emit and publishes
   * inline. Only a stored record can carry that verdict (#3359).
   */
  function validResult(
    value: unknown,
    parked: boolean,
  ): value is StoredBuildResult {
    if (typeof value !== "object" || value === null) return false;
    const result = value as Partial<StoredBuildResult>;
    return (
      Number.isInteger(result.status) &&
      typeof result.stdout === "string" &&
      typeof result.stderr === "string" &&
      (result.environmentInputs === undefined ||
        EnvironmentInputDigests.is(result.environmentInputs)) &&
      (result.compilerObservations === undefined ||
        (typeof result.compilerObservations === "object" &&
          result.compilerObservations !== null &&
          !Array.isArray(result.compilerObservations))) &&
      (result.processCompletedNormally === undefined ||
        typeof result.processCompletedNormally === "boolean") &&
      (result.checkFailed === undefined ||
        (!parked &&
          result.checkFailed === true &&
          result.status !== 0 &&
          result.bundledOutputs === undefined &&
          result.emittedFiles === undefined &&
          (result.emittedSources === undefined ||
            (typeof result.emittedSources === "object" &&
              result.emittedSources !== null &&
              !Array.isArray(result.emittedSources) &&
              Object.keys(result.emittedSources).length === 0)))) &&
      Array.isArray(result.diagnostics) &&
      result.diagnostics.every(
        (item) =>
          typeof item === "object" &&
          item !== null &&
          (item.file === null || typeof item.file === "string") &&
          (item.category === "error" ||
            item.category === "warning" ||
            item.category === "message" ||
            item.category === "suggestion") &&
          (typeof item.code === "string" || Number.isInteger(item.code)) &&
          typeof item.messageText === "string" &&
          (item.start === undefined ||
            (Number.isInteger(item.start) && item.start >= 0)) &&
          (item.length === undefined ||
            (Number.isInteger(item.length) && item.length >= 0)) &&
          (item.line === undefined ||
            (Number.isInteger(item.line) && item.line > 0)) &&
          (item.character === undefined ||
            (Number.isInteger(item.character) && item.character > 0)),
      )
    );
  }

  /** Recover the exact variant from a producer job's recorded inputs. */
  function parkedJobKey(job: ReturnType<typeof unsealJob>): string | undefined {
    // Only a storable result is parked, and the key names whether the request
    // was emit-only, so a result that completed normally keeps its key.
    if (
      job === undefined ||
      (job.result.status !== 0 && job.result.processCompletedNormally !== true)
    )
      return undefined;
    const inputs = job.result.environmentInputs ?? {};
    return environmentKey(
      job.identity,
      Object.keys(inputs)
        .sort()
        .map((name) => [name, inputs[name]!]),
    );
  }

  /**
   * The name a request gives its documents, which they also hold in its place.
   * The request itself lists variables with their values (#3916).
   */
  function identityKey(request: string): string {
    return digest(FORMAT + "\0replay\0" + request);
  }

  /** Bind one build identity to its variables in order, each with its digest. */
  function environmentKey(
    identity: string,
    entries: readonly (readonly [name: string, digest: string])[],
  ): string {
    return entries.length === 0
      ? identity
      : digest(identity + "\0" + JSON.stringify(entries));
  }

  /** A result as a document may hold it, without the value of a variable. */
  function withDigests<
    T extends { environmentInputs?: Record<string, string | null> },
  >(result: T) {
    const { environmentInputs: values } = result;
    return values === undefined
      ? result
      : { ...result, environmentInputs: EnvironmentInputDigests.of(values) };
  }

  /** Cover the result, its unfinished proof and its output evidence (#3392). */
  function sealJob(job: {
    result: TtscBuildResult;
    [field: string]: unknown;
  }): object {
    const payload = { ...job, result: withDigests(job.result) };
    return { ...payload, checksum: digest(JSON.stringify(payload)) };
  }

  /** Decode the same producer proof for delivery, seeding and retirement. */
  function unsealJob(value: unknown) {
    if (typeof value !== "object" || value === null) return undefined;
    const { checksum, ...job } = value as Record<string, unknown>;
    if (
      job.format !== PARKED_FORMAT ||
      typeof job.identity !== "string" ||
      typeof job.emitDir !== "string" ||
      !path.isAbsolute(job.emitDir) ||
      typeof job.outputStamp !== "string" ||
      typeof job.recorded !== "boolean" ||
      typeof checksum !== "string" ||
      !validResult(job.result, true) ||
      checksum !== digest(JSON.stringify(job))
    )
      return undefined;
    return {
      checksum,
      format: job.format,
      identity: job.identity,
      emitDir: job.emitDir,
      outputStamp: job.outputStamp,
      recorded: job.recorded,
      result: job.result,
      state: job.state,
    };
  }

  /**
   * A directory move preserves the identities of its files. Trust the private
   * store to report writes through these stamps. This cannot detect damage that
   * preserves all metadata. Reading the bodies would defeat parking for short
   * runs and oversized emits (#1859, #2153, #3392).
   */
  function stampOutput(stamps: string[], name: string, file: string): number {
    const stat = fs.lstatSync(file, { bigint: true });
    if (!stat.isFile()) throw new Error("nonordinary parked runtime output");
    stamps.push(
      [name, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(
        "\0",
      ),
    );
    return Number(stat.size);
  }

  /** A directory enumeration and an archive walk can visit names in any order. */
  function outputStamp(stamps: string[]): string {
    return digest(JSON.stringify(stamps.sort()));
  }

  /** Capture the producer's regular files without opening their bodies. */
  function captureOutputs(
    outputs: string,
    canChange?: (directory: string) => boolean,
  ): string {
    if (!fs.lstatSync(outputs).isDirectory())
      throw new Error("unsafe runtime output root");
    const stamps: string[] = [];
    const safe = canMoveTree(outputs, canChange, (file) => {
      stampOutput(stamps, file.slice(outputs.length + 1), file);
    });
    if (!safe) throw new Error("unsafe runtime outputs");
    return outputStamp(stamps);
  }

  /** Index regular descendants and check the original population (#3295, #3392). */
  function parkedFiles(
    parked: string,
    expected: string,
    canChange?: (directory: string) => boolean,
  ): ReadonlySet<string> {
    const prefix = path.join(parked, "outputs") + path.sep;
    const files = new Set<string>();
    const stamps: string[] = [];
    const safe = canMoveTree(parked, canChange, (file) => {
      if (!file.startsWith(prefix)) return;
      const name = file.slice(prefix.length);
      files.add(name);
      stampOutput(stamps, name, file);
    });
    if (!safe || outputStamp(stamps) !== expected)
      throw new Error("unsafe or changed parked runtime outputs");
    return files;
  }

  /** Check a complete move tree without following linked directories. */
  function canMoveTree(
    directory: string,
    canChange?: (directory: string) => boolean,
    visitFile?: (file: string) => void,
  ): boolean {
    if (canChange === undefined && visitFile === undefined) return true;
    if (canChange?.(directory) === false) return false;
    try {
      const children =
        process.platform === "win32"
          ? fs.readdirSync(directory, { withFileTypes: true })
          : readPosixDirectoryEntries(directory);
      return children.every((child) => {
        const name = child.name.toString();
        if (
          (Buffer.isBuffer(child.name) &&
            !Buffer.from(name).equals(child.name)) ||
          child.isSymbolicLink()
        )
          return false;
        if (child.isDirectory())
          return canMoveTree(path.join(directory, name), canChange, visitFile);
        if (visitFile !== undefined) {
          if (!child.isFile()) return false;
          visitFile(path.join(directory, name));
        }
        return true;
      });
    } catch {
      return false;
    }
  }

  /** Qualify the recorded build plan against its original run and store. */
  function canPark(
    request: ParkRequest,
    runDir: string | undefined,
    store: string | undefined,
    canChange: (directory: string) => boolean,
    recorded: boolean,
  ): boolean {
    if (
      runDir === undefined ||
      store === undefined ||
      !canChange(runDir) ||
      !canChange(request.parked)
    )
      return false;
    const launcherAdoption = recorded ? request.launcherAdoption : undefined;
    if (
      !ownsParkOutput(runDir, request, recorded) ||
      (launcherAdoption !== undefined &&
        (request.carried === undefined || !isEntry(runDir, request.outputs)))
    )
      return false;
    if (
      !isParkedAddress(store, request.parked) ||
      fs.lstatSync(request.parked, { throwIfNoEntry: false }) !== undefined
    )
      return false;
    if (request.carried !== undefined) {
      const prefix = request.outputs + ".parked-";
      if (
        typeof request.carried !== "string" ||
        !request.carried.startsWith(prefix) ||
        !/^[0-9a-f-]{36}$/.test(request.carried.slice(prefix.length)) ||
        !canMoveTree(request.carried, canChange)
      )
        return false;
      const jobFile = path.join(request.carried, "job.json");
      if (!fs.lstatSync(jobFile).isFile()) return false;
      const previous = unsealJob(JSON.parse(fs.readFileSync(jobFile, "utf8")));
      const replacement = unsealJob(request.job);
      if (
        previous === undefined ||
        (request.job !== undefined &&
          (replacement === undefined ||
            replacement.emitDir !== previous.emitDir ||
            replacement.outputStamp !== previous.outputStamp))
      )
        return false;
      const carriedOutput = path.join(request.carried, "outputs");
      const outputsInCarry =
        fs
          .lstatSync(carriedOutput, {
            throwIfNoEntry: false,
          })
          ?.isDirectory() === true;
      if (
        launcherAdoption !== undefined &&
        (typeof launcherAdoption?.key !== "string" ||
          typeof launcherAdoption.carriedIdentity !== "string" ||
          typeof launcherAdoption.outputIdentity !== "string" ||
          path.basename(path.dirname(request.parked)) !==
            launcherAdoption.key + ".pending" ||
          parkedJobKey(previous) !== launcherAdoption.key ||
          (replacement !== undefined &&
            parkedJobKey(replacement) !== launcherAdoption.key) ||
          parkedIdentity(request.carried) !==
            launcherAdoption.carriedIdentity ||
          parkedIdentity(outputsInCarry ? carriedOutput : request.outputs) !==
            launcherAdoption.outputIdentity)
      )
        return false;
      if (outputsInCarry) return true;
    } else {
      if (!isFreshParkJob(request)) return false;
      if (
        recorded &&
        isEntry(runDir, request.outputs) &&
        (!canChange(request.outputs) ||
          parkedIdentity(request.outputs) !==
            request.replacement?.outputIdentity)
      )
        return false;
    }
    return canMoveTree(request.outputs, canChange);
  }

  /** Match a fresh plan to the output named by its producer job. */
  function isFreshParkJob(request: ParkRequest): boolean {
    return (
      typeof request.job === "object" &&
      request.job !== null &&
      "format" in request.job &&
      request.job.format === PARKED_FORMAT &&
      "emitDir" in request.job &&
      request.job.emitDir === request.outputs
    );
  }

  /** Project and entry-only outputs share the private fs subtree. */
  function isEntry(runDir: string, output: string): boolean {
    return output.startsWith(path.join(runDir, "fs") + path.sep);
  }

  /** Validate the original run-relative source spelling for parking or replay. */
  function ownsParkOutput(
    runDir: string,
    request: ParkRequest,
    recorded: boolean,
  ): boolean {
    const output = request.outputs;
    const relative = path.relative(runDir, output);
    if (path.join(runDir, relative) !== output) return false;
    const [area, key, generation, ...extra] = relative.split(path.sep);
    if (area === "fs" && key !== undefined) {
      if (!recorded) return true;
      if (request.carried !== undefined)
        return request.launcherAdoption !== undefined;
      // A path alone cannot authorize a saved entry move (#3513). Bind
      // the producer job to its variant here and the native identity to
      // the output at its current location, before or after the rename.
      const job = unsealJob(request.job);
      const variant = parkedJobKey(job);
      return (
        typeof request.replacement?.outputIdentity === "string" &&
        job?.emitDir === output &&
        variant !== undefined &&
        path.basename(path.dirname(request.parked)) === variant + ".pending"
      );
    }
    return (
      area === "deps" &&
      /^[0-9a-f]{16}$/.test(key ?? "") &&
      /^gen-[0-9a-f]{32}$/.test(generation ?? "") &&
      extra.length === 0
    );
  }

  const PARKED_FORMAT = "ttsx-runtime-parked-v3";

  /** A managed build kept as a fallback after record publication. */
  const PUBLISHED_FALLBACK = "publication-completed";

  // A worker's saved job predates recording. Keep it byte-for-byte for
  // replay of the move. Bind the archive payload to that sealed job and the
  // native output directory. The new header has the same byte cost (#3545).
  function completionHash(
    checksum: string,
    outputIdentity: string,
    hash: string,
  ): string {
    return digest(JSON.stringify([checksum, outputIdentity, hash]));
  }

  /** Never let a partial proof change the priority of a parked build. */
  function saveCompletion(
    receipt: NonNullable<ReturnType<typeof publicationReceipt>>,
    payload: string,
    hash: string,
    canChange: (directory: string) => boolean,
  ): void {
    const { file, checksum, outputIdentity } = receipt;
    const directory = path.dirname(file);
    if (!canChange(directory)) return;
    const header = JSON.stringify({
      format: FORMAT,
      hash: completionHash(checksum, outputIdentity, hash),
    });
    const temporary = path.join(
      directory,
      crypto.randomUUID() + COMPLETION_SUFFIX,
    );
    const fd = fs.openSync(temporary, "wx");
    try {
      try {
        fs.writeFileSync(fd, `${header}\n${payload}`);
      } finally {
        fs.closeSync(fd);
      }
      if (!canChange(directory)) return;
      fs.renameSync(temporary, file);
    } catch (error) {
      if (canChange(directory)) fs.rmSync(temporary, { force: true });
      throw error;
    }
  }

  /** A concurrent move can replace the parked tree during publication. */
  function markPublished(
    directory: string,
    identity: string | undefined,
    canChange: (directory: string) => boolean,
    identify = parkedIdentity,
    proof?: { checksum: string; payload: string; hash: string },
  ): void {
    if (identity === undefined) return;
    const file = path.join(directory, PUBLISHED_FALLBACK);
    const owns = (folder: string) =>
      canChange(folder) && identify(folder) === identity;
    if (proof === undefined) {
      if (owns(directory)) fs.writeFileSync(file, "", { flag: "wx" });
      return;
    }
    if (!canChange(directory)) return;
    const outputIdentity = parkedIdentity(path.join(directory, "outputs"));
    if (outputIdentity !== undefined)
      saveCompletion(
        { file, checksum: proof.checksum, outputIdentity },
        proof.payload,
        proof.hash,
        owns,
      );
  }

  /** A value as a publication step sequence with no step of its own. */
  // eslint-disable-next-line require-yield
  function* lift<T>(value: T): Generator<void, T> {
    return value;
  }

  /** Hash encoded input or document bytes with SHA-256. */
  function digest(text: string | Buffer): string {
    return crypto.createHash("sha256").update(text).digest("hex");
  }

  /** Verify a stored record's format and checksum, and parse it once. */
  function parseRecord(
    text: string,
    completion?: { checksum: string; outputIdentity: string },
  ): { record: any; entry: any } {
    const headerEnd = text.indexOf("\n");
    if (headerEnd === -1) throw new Error("invalid runtime cache checksum");
    const record = JSON.parse(text.slice(0, headerEnd));
    const payload = text.slice(headerEnd + 1);
    if (record?.format !== FORMAT)
      throw new Error("invalid runtime cache checksum");
    const hash = digest(payload);
    const expected =
      completion === undefined
        ? hash
        : completionHash(completion.checksum, completion.outputIdentity, hash);
    if (record.hash !== expected)
      throw new Error("invalid runtime cache checksum");
    return { record, entry: JSON.parse(payload) };
  }

  /** Validate and move a producer's output names before delivery. */
  function relocate(
    result: TtscBuildResult,
    previous: string,
    current: string,
    outputs?: Pick<ReadonlySet<string>, "has">,
  ): TtscBuildResult {
    const { bundledOutputs: _previousBundle, ...producer } = result;
    const native = (file: string): string =>
      path.sep === "/" ? file : file.replaceAll("/", path.sep);
    const root = native(previous);
    if (!isAbsoluteLocalProjectInputPath(root) || path.normalize(root) !== root)
      throw new Error("invalid runtime provenance root");
    const prefix = root + path.sep;
    const move = (output: string, index: typeof outputs): string => {
      const file = native(output);
      let relative: string;
      if (file.startsWith(prefix)) relative = file.slice(prefix.length);
      else {
        // An alternate drive spelling can name the same root. Reject dots
        // before path.relative folds them away (#3258).
        if (
          !isAbsoluteLocalProjectInputPath(file) ||
          file.endsWith(path.sep) ||
          path.normalize(file) !== file
        )
          throw new Error("invalid runtime provenance path");
        relative = path.relative(root, file);
      }
      if (index !== undefined) {
        if (!index.has(relative))
          throw new Error("missing runtime cache provenance output");
      } else if (!RuntimeEmitBundle.safeRelative(relative)) {
        throw new Error("runtime provenance escapes its output root");
      }
      return path.join(current, relative);
    };
    const rebase = <T>(
      entries: Readonly<Record<string, T>> | undefined,
      index?: typeof outputs,
    ): Record<string, T> | undefined => {
      if (entries === undefined) return undefined;
      const moved: Record<string, T> = {};
      for (const output of Object.keys(entries)) {
        const target = move(output, index);
        if (Object.hasOwn(moved, target))
          throw new Error("duplicate runtime provenance output");
        moved[target] = entries[output]!;
      }
      return moved;
    };
    return {
      ...producer,
      emittedFiles: result.emittedFiles?.map((file) => move(file, outputs)),
      emittedSources: rebase(result.emittedSources, outputs),
      // A refusal can name a file the emitter never wrote. Its path must
      // still stay inside the run and remain distinct from other refusals.
      emittedSourceProofFailures: rebase(result.emittedSourceProofFailures),
      stdout: result.stdout.split(previous).join(current),
      stderr: result.stderr.split(previous).join(current),
    };
  }
}
