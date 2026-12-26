import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { E2ETrace } from "../../../internal/E2ETrace";
import { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "../../../plugin/internal/source/SourceBuildCacheLayout";
import { recordCacheFileUse } from "../../../plugin/internal/source/recordCacheFileUse";

/**
 * Witness the content of a compiler-selected input population, reusing each
 * file's recorded hash while that file's own native metadata still proves it.
 * Selection remains compiler-owned and is repeated by the caller; this record
 * never decides source membership or resolution.
 *
 * WARNING (samchon/ttsc#1852): the proof is kept per file, never per
 * population. One aggregate record over the whole selected vector was discarded
 * by any single change in it, so editing one source, adding one file, or a tool
 * moving one manifest's change stamp made every capture read and hash every
 * selected file again, in every project that reached it. A capture also asked
 * the filesystem for each file's physical path twice. Both made a full cache
 * hit cost more than the compile it replaced.
 *
 * @evidence contracts/common.md#principled-implementation A row pairs one file's content hash with its physical path and its device, inode, mode, size, modification and change stamps, written only around an actual byte read whose metadata held still. It stands only while all of them still match and both stamps precede the store's same-device reference; current absence is observed separately.
 * @evidence contracts/common.md#clear-and-simple-design One record per subject, and one for the files all subjects share, hold every row, so a population costs at most two record reads, and each file is judged alone, so a change costs that file's bytes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unavailable, unseparable or moved observations read real content, a file that moves during its read fails the capture, and compiler selection is never inferred from recorded paths.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes content reuse from source selection, states the regression this shape prevents and the metadata authority and fallback.
 * @evidence contracts/portability.md#os-neutral-implementation Native lstat, realpath and bigint metadata retain physical targets and device-specific stamp authority, without platform case guesses.
 * @evidence contracts/performance.md#efficient-algorithms A capture opens at most two records. It resolves each non-link parent once. A miss and any requested projection share one read. A digest hit needs bytes only for a requested projection.
 * @evidence contracts/performance.md#reuse-equivalent-work Captures in any process share a file's hash while that file's separable metadata and physical path equal the row's; an edit, replacement, retarget or fresh stamp withdraws that row alone.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The collected identity store owns one record per subject, rewritten to the rows of the latest population only when a row changed, and one per shared directory, bounded by its files; a session's maps live until it closes, and no handle is retained.
 */
export namespace RuntimeInputContents {
  /**
   * One selected path with its physical path and its hash under the session's
   * codec, or two nulls for a path that names nothing.
   *
   * @evidence contracts/common.md#principled-implementation Path, physical target and content are the three facts a consumer compares; absence is the explicit null pair rather than an omitted row.
   * @evidence contracts/common.md#clear-and-simple-design A positional triple serializes compactly into snapshots that hold one row per input.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A null hash never stands for unread content; it accompanies a null physical path only.
   * @evidence contracts/common.md#meaningful-documentation The prose names each position and the absent form.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type carries native path strings without interpreting them.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type holds no resource.
   */
  export type Row = [
    file: string,
    physical: string | null,
    hash: string | null,
  ];

  /**
   * One capture's observations: each path is witnessed once, in any number of
   * batches, and the record is published when the session closes.
   *
   * @evidence contracts/common.md#principled-implementation Later batches may depend on earlier answers, such as the manifests above a file's physical directory, while every path is still observed exactly once under one record reading.
   * @evidence contracts/common.md#clear-and-simple-design Two operations: witness paths, then publish what was learned.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Closing without a store or without a changed row writes nothing; no witness is fabricated for an unobserved path.
   * @evidence contracts/common.md#meaningful-documentation Members state batch order, repeat behavior and publication.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The interface performs no native operation; open implements them.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The interface runs no algorithm; open states the work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface grants no reuse; open states it.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The opener owns the session for one capture and releases its maps by dropping it after close.
   */
  export interface Session {
    /**
     * Witness `inputs` and return their rows in the given order. A path already
     * witnessed in this session returns its first row. A projection can ask
     * for the bytes of a present file. Consume them synchronously without
     * modifying them. Only digests survive across calls (#3389).
     *
     * @evidence contracts/common.md#principled-implementation One capture states one answer per path, so a path asked for twice gets the witness already taken instead of a second observation that could disagree.
     * @evidence contracts/common.md#clear-and-simple-design Batches let a caller derive later paths from earlier rows while the session keeps the single-witness rule.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed witness throws; no row is returned for a path that could not be observed.
     * @evidence contracts/common.md#meaningful-documentation The prose states order and repeat behavior.
     * @evidence contracts/portability.md#os-neutral-implementation Paths are native absolute spellings witnessed by the session's native metadata and resolution.
     * @evidence contracts/performance.md#efficient-algorithms One witness per path. A projection sees the witness bytes immediately, or one read verified against a reused hash.
     * @evidence contracts/performance.md#reuse-equivalent-work A repeated path reuses this session's row; cross-capture reuse is the record's.
     * @evidence contracts/performance.md#bound-retention-and-release-resources Rows are retained for the session and returned by reference; no handle is held.
     */
    observe(inputs: readonly string[], projection?: Projection): Row[];

    /**
     * In a settled session, require `directory`'s entries to have last moved
     * before the clock reference, so a listing taken before this call is the
     * one a compile after the reference read. Adding, removing or renaming an
     * entry restamps its directory; editing an entry does not. It throws
     * {@link UnsettledInput} as a file's witness does. Unstamped sessions ask
     * nothing. A missing directory is ignored unless `nearest` requests the
     * closest existing ancestor to witness a missing child (#3287). Pass
     * the missing name itself so a dangling link cannot be skipped (#3386).
     *
     * @evidence contracts/common.md#principled-implementation A directory's stamps move with its entries, so stamps that end before the reference show its current entries are those of that instant, as a file's show its bytes are.
     * @evidence contracts/common.md#clear-and-simple-design The same reference and refusal serve directories and files.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts An unordered listing is refused, never recorded as the compile's.
     * @evidence contracts/common.md#meaningful-documentation The prose states what restamps a directory, the call order and the refusal.
     * @evidence contracts/portability.md#os-neutral-implementation Native bigint stat stamps and device numbers, compared per device as files are.
     * @evidence contracts/performance.md#efficient-algorithms One lstat per level. Only a link needs a stat of its target too.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The check grants no reuse; the recorded listing does.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
     */
    settleDirectory(directory: string, nearest?: boolean): void;

    /**
     * In a settled session, require every link and folder on the way to a
     * witnessed input or a settled directory to have come there before the
     * clock reference. The other checks read the file at the end of the path,
     * so older files put there after the compile would pass them, and the
     * compile's output would be recorded under bytes it never read. It throws
     * {@link UnsettledInput} as a file's witness does.
     *
     * - A link must have last moved before the reference (samchon/ttsc#2807).
     * - A folder must not have been renamed into place (samchon/ttsc#2818). A
     *   rename moves the folder's change time and adds an entry to its parent.
     *   Adding or removing an entry of the folder itself moves both of its
     *   times and leaves the parent alone. That is accepted, since a program
     *   may write files beside its sources. A folder is refused when its change
     *   time moved alone, or when its parent's entries moved as well. The
     *   second also refuses a folder and a parent that each gained an entry
     *   from another process during the compile, since the times cannot tell
     *   the two apart. A build in doubt is not recorded, and the next launch
     *   compiles once more.
     * - A folder of the session's `inPlace` stood there when the compile ended.
     *   The program writes after that, so what moved since says nothing about
     *   the compile (samchon/ttsc#2897). It may have been away for a read of
     *   this session, so every witness is taken again while the folder holds
     *   still.
     *
     * Call it once, after the last batch: a path that has not moved by then did
     * not move during the compile or between two batches either. A component on
     * a device without a reference, such as macOS's sealed `/var`, is ordered
     * before the earliest reference of the session.
     *
     * @param relisted Whether every listing the caller took reads the same
     *   again. It is asked only when a folder of `inPlace` moved.
     * @evidence contracts/common.md#principled-implementation Pointing a link elsewhere replaces its entry and so its stamps, and a rename moves a folder's change time and its parent's entries; every component of each spelling and of each link's target is ordered, by the reference or by the end of the compile.
     * @evidence contracts/common.md#clear-and-simple-design One walk after the last read orders every component; no batch needs its own check.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A component that moved during the compile is refused even when the bytes below it are unchanged, because what it held earlier is unknown, and an ambiguous folder is refused too. A folder that moved later needs its identity and every witness again.
     * @evidence contracts/common.md#meaningful-documentation The prose states what the other checks miss, each rule, the call order and the device exception.
     * @evidence contracts/portability.md#os-neutral-implementation Native lstat, readlink and realpath cover symbolic links and Windows junctions; stamps are compared per device.
     * @evidence contracts/performance.md#efficient-algorithms One metadata request per distinct path component above the inputs, far fewer than the inputs themselves, and one more for each folder whose entries moved. Only a folder the program wrote to costs one more request per witness.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The check grants no reuse; the recorded witnesses do.
     * @evidence contracts/performance.md#bound-retention-and-release-resources The walked paths live for the call and the linked inputs for the session.
     */
    settlePaths(relisted?: () => boolean): void;

    /**
     * Publish the record when a row changed, and report the capture's content
     * reads. Call once, after the last batch. `complete` states that the
     * session witnessed its whole population, which then replaces the record;
     * otherwise the rows it did not witness are kept.
     *
     * @evidence contracts/common.md#principled-implementation Only rows whose read was bracketed by equal separable metadata are published, and only when the population's rows differ from the record read at opening.
     * @evidence contracts/common.md#clear-and-simple-design Publication is one explicit step after every batch, so a record always describes a whole population.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A publication failure is ignored because the witnesses already returned stand without it.
     * @evidence contracts/common.md#meaningful-documentation The prose states the publication condition, the report and the single call.
     * @evidence contracts/portability.md#os-neutral-implementation The record is replaced atomically in its own directory by the cache layout owner.
     * @evidence contracts/performance.md#efficient-algorithms An unchanged population writes nothing beyond a use stamp; a changed one serializes its rows once.
     * @evidence contracts/performance.md#reuse-equivalent-work The published rows are what later captures in any process reuse.
     * @evidence contracts/performance.md#bound-retention-and-release-resources A complete session's record keeps only its population's rows, so it does not grow with paths no longer selected; a partial session adds its rows to the record's.
     */
    close(complete?: boolean): void;
  }

  /**
   * Begin one capture for `subject`, the selected project's config path, which
   * only names the record. Without a store every path is read.
   *
   * A path is witnessed from one `lstat`. An entry that is not a link takes its
   * physical path from its directory's, resolved once per directory for the
   * session; a link is resolved itself and judged by its target's metadata.
   * Only `ENOENT` and `ENOTDIR` witness absence; any other failure, an entry
   * that is neither a regular file nor a link to one, and a file whose metadata
   * or physical path moved around its read fail the capture, so the caller
   * builds instead of trusting a torn observation.
   *
   * @param subject Absolute config path naming the record.
   * @param store The run's opened identity store, if any.
   * @param codec How a file's bytes become its hash, with a name that keeps its
   *   record apart: raw bytes by default, or a consumer's own decoding, such as
   *   the text a compiler read.
   * @param stamped Require every existing input's stamps to end before the
   *   store's clock reference, throwing {@link UnsettledInput} otherwise. A
   *   caller that witnesses, after a compile, the files that compile read opens
   *   its store before the compile, sets this, and ends with
   *   {@link Session.settlePaths}, so every hash it gets is of the bytes the
   *   compiler read. A map supplies the clock references of a store opened
   *   before an earlier compile instead, for a compile whose witnesses are
   *   taken by a later process.
   * @param shared Physical directory whose files every project of the store
   *   selects, such as the compiler's own library. Their rows lie in one record
   *   per store under the same proof rules, so the next project reads none of
   *   them again (samchon/ttsc#2205).
   * @param inPlace What {@link foldersInPlace} answered when the compile ended,
   *   for {@link Session.settlePaths}. An absent input it names is refused with
   *   {@link UnsettledInput}, since the compile may have read it.
   * @evidence contracts/common.md#principled-implementation A non-link entry's physical path is its directory's physical path plus its own name, so one resolution per directory states what a resolution per file stated; link entries keep their own resolution. A read is bracketed by equal metadata and physical observations, and a row is recorded only when both were separable.
   * @evidence contracts/common.md#clear-and-simple-design Record reading, per-path witnessing and publication are the session's three steps; the identity store keeps location, version and collection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing, foreign or malformed records and rows mean a real read, never an empty or guessed hash; a non-missing native error never becomes absence.
   * @evidence contracts/common.md#meaningful-documentation The prose states the witness method per entry kind, the absence rule and each failure effect.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat identifies links, including Windows junctions; realpath.native resolves directories and links, and device references stay per native device.
   * @evidence contracts/performance.md#efficient-algorithms Each distinct path needs a metadata check. Misses share bytes with projections. A requested projection of a digest hit costs one verified read. Each record is parsed at most once.
   * @evidence contracts/performance.md#reuse-equivalent-work A row is reused across captures and processes under equal physical path and separable signature; rows are independent, so one file's change leaves every other row valid.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A complete capture drops unselected project rows. Partial captures and shared library records preserve other rows. The maps last one session and no handle is retained.
   */
  export function open(
    subject: string,
    store: PluginContentIdentities.Store | undefined,
    codec: Codec = RAW,
    stamped: boolean | ReadonlyMap<bigint, bigint> = false,
    shared?: string,
    inPlace?: ReadonlyMap<string, string>,
  ): Session {
    const ledger = (subject: string): Ledger => {
      const location =
        store === undefined
          ? undefined
          : PluginContentIdentities.recordLocation(
              store,
              `${KIND}:${codec.name}`,
              subject,
            );
      return {
        subject,
        location,
        known:
          store === undefined || location === undefined
            ? new Map<string, StoredRow>()
            : readRecord(location, store.version, subject),
        current: new Map(),
        changed: false,
        reused: false,
      };
    };
    // A partial proof can stop before it needs either record (#3143).
    let own: Ledger | undefined;
    let common: Ledger | undefined;
    const directories = new Map<string, string>();
    const observed = new Map<string, Row>();
    /** Inputs that are links themselves, for `settlePaths` to walk. */
    const linked = new Set<string>();
    /** Each witnessed file's signature, or null for an absent one. */
    const signatures = new Map<string, string | null>();
    let contentReads = 0;

    /** The clock references a stamped session orders its inputs against. */
    const clock = (): ReadonlyMap<bigint, bigint> =>
      typeof stamped === "boolean"
        ? (store?.references ?? NO_REFERENCES)
        : stamped;
    const directory = (location: string): string => {
      let physical = directories.get(location);
      if (physical === undefined) {
        physical = fs.realpathSync.native(location);
        directories.set(location, physical);
      }
      return physical;
    };
    /** One metadata reading of `file`: its physical path and target metadata. */
    const stat = (
      file: string,
    ): { physical: string; stats: fs.BigIntStats } | null => {
      try {
        const entry = fs.lstatSync(file, { bigint: true });
        if (entry.isSymbolicLink()) {
          if (stamped !== false) linked.add(file);
          return {
            physical: fs.realpathSync.native(file),
            stats: fs.statSync(file, { bigint: true }),
          };
        }
        return {
          physical: path.join(
            directory(path.dirname(file)),
            path.basename(file),
          ),
          stats: entry,
        };
      } catch (error) {
        if (!missing(error)) throw error;
        return null;
      }
    };
    const deliver = (
      row: Row,
      projection?: Projection,
      bytes?: Buffer,
    ): Row => {
      const [file, , hash] = row;
      if (hash !== null && projection?.needs(file, hash)) {
        // A ledger hit carries no bytes. Only project a second reading if
        // it still has the witnessed digest (#3389).
        if (bytes === undefined) {
          bytes = fs.readFileSync(file);
          ++contentReads;
          if (codec.digest(bytes) !== hash)
            throw new Error("Compiler input changed before projection.");
        }
        projection.take(file, bytes);
      }
      return row;
    };
    const witness = (file: string, projection?: Projection): Row => {
      const before = stat(file);
      if (before === null) {
        // The compile may have read what left since.
        if (stamped !== false && inPlace?.has(file) === true)
          throw new UnsettledInput(
            `Input left after the reference: ${file}`,
            false,
          );
        if (stamped !== false) signatures.set(file, null);
        return [file, null, null];
      }
      const state = signature(before.stats, store);
      if (stamped !== false) {
        signatures.set(file, state.signature);
        const references = clock();
        if (!references.has(before.stats.dev))
          throw new UnsettledInput(
            `No clock reference for the device of ${file}`,
            true,
          );
        if (!PluginContentIdentities.separable(references, before.stats))
          throw new UnsettledInput(
            `Input moved after the reference: ${file}`,
            false,
          );
      }
      // Projects reach a shared file by their own spellings, so its row is
      // named by its physical path.
      const isShared =
        shared !== undefined && before.physical.startsWith(shared + path.sep);
      // The recording process proved its own clock. This capture must also
      // be able to order the file against the current device reference.
      const record = !state.separable
        ? undefined
        : isShared
          ? (common ??= ledger(shared))
          : (own ??= ledger(subject));
      const name = isShared ? before.physical : file;
      const row = record?.known.get(name);
      if (
        record !== undefined &&
        row !== undefined &&
        row[0] === before.physical &&
        row[1] === state.signature
      ) {
        record.reused = true;
        if (!isShared) record.current.set(name, row);
        return deliver([file, before.physical, row[2]], projection);
      }
      const bytes = fs.readFileSync(file);
      const hash = codec.digest(bytes);
      contentReads++;
      const after = stat(file);
      if (
        after === null ||
        after.physical !== before.physical ||
        signature(after.stats, store).signature !== state.signature
      )
        throw new Error("Compiler input changed during observation.");
      if (record !== undefined) {
        // A shared record keeps every project's rows. Update it directly
        // so another spelling in this capture can reuse the same proof.
        const rows = isShared ? record.known : record.current;
        rows.set(name, [before.physical, state.signature, hash]);
        record.changed = true;
      }
      return deliver([file, before.physical, hash], projection, bytes);
    };

    return {
      settleDirectory: (location, nearest = false) => {
        if (stamped === false) return;
        let entry: fs.BigIntStats | undefined;
        for (;;) {
          try {
            entry = fs.lstatSync(location, {
              bigint: true,
              throwIfNoEntry: false,
            });
          } catch (error) {
            if (!missing(error)) throw error;
          }
          if (entry !== undefined) break;
          if (!nearest) return;
          const parent = path.dirname(location);
          if (parent === location)
            throw new UnsettledInput(`No parent for ${location}`, false);
          location = parent;
        }
        let stats = entry;
        try {
          // A dangling link lost its target outside the lexical parent.
          // The parent stamp cannot order that loss (#3386).
          if (entry.isSymbolicLink())
            stats = fs.statSync(location, { bigint: true });
          directory(location);
        } catch (error) {
          if (!missing(error)) throw error;
          throw new UnsettledInput(
            `Unresolved input after the reference: ${location}`,
            false,
          );
        }
        const references = clock();
        if (!references.has(stats.dev))
          throw new UnsettledInput(
            `No clock reference for the device of ${location}`,
            true,
          );
        if (!PluginContentIdentities.separable(references, stats))
          throw new UnsettledInput(
            `Directory moved after the reference: ${location}`,
            false,
          );
      },
      settlePaths: (relisted) => {
        if (stamped === false) return;
        const references = clock();
        const refuse = (location: string): never => {
          throw new UnsettledInput(
            `Path moved after the reference: ${location}`,
            false,
          );
        };
        /** Folders the program wrote to, with their change times. */
        const written = new Map<string, bigint>();
        climb(
          [...directories.keys(), ...linked],
          new Set(),
          (location, entry) => {
            if (!movedSince(references, location, entry)) return;
            if (inPlace?.get(location) !== identity(entry)) refuse(location);
            written.set(location, entry.ctimeNs);
          },
        );
        if (written.size === 0) return;
        for (const [file, before] of signatures) {
          const now = stat(file);
          if (
            before !==
            (now === null ? null : signature(now.stats, store).signature)
          )
            refuse(file);
        }
        if (relisted?.() === false) refuse(subject);
        // The folder stayed for the second reading, which so went through it.
        for (const [location, changed] of written)
          if (fs.lstatSync(location, { bigint: true }).ctimeNs !== changed)
            refuse(location);
      },
      observe: (inputs, projection) =>
        inputs.map((file) => {
          const prior = observed.get(file);
          if (prior !== undefined) return deliver(prior, projection);
          const row = witness(file, projection);
          observed.set(file, row);
          return row;
        }),
      close: (complete = false) => {
        // A session that witnessed its whole population replaces the record:
        // a recorded path the population no longer selects, or no longer
        // proves, leaves it. A partial one, such as a replay that stopped at
        // the first moved input, keeps every row it did not witness; replacing
        // the record with the few rows a failed proof reached made the next
        // capture read every file again (samchon/ttsc#1859). One project never
        // selects the whole shared population, so that record only gains rows.
        if (complete) own ??= ledger(subject);
        if (own !== undefined) publish(own, store, complete);
        if (common !== undefined) publish(common, store, false);
        E2ETrace.capabilityResolution("runtime-input-content", {
          project: subject,
          inputs: observed.size,
          contentReads,
        });
      },
    };
  }

  /**
   * The folders above `files` that no rename has touched since `references`,
   * each with its device and inode.
   *
   * Ask it when a compile ends and before the program it built starts. The
   * files are hashed later, and by then the program may have added entries to a
   * folder and to its parent. Those stamps look like a rename
   * ({@link Session.settlePaths}), which this answer rules out for the compile.
   * A file that is gone, or a folder on the way that cannot be read, is left
   * out.
   *
   * The answer also names each unreported file the compile may have read. That
   * is one standing there, or one absent from a folder whose entries moved
   * since the references. The program may delete it before the hashing, which
   * would then record that the compile found nothing.
   *
   * @param files Absolute paths of files the compile read.
   * @param references The clock references minted before the compile.
   * @param unreported Files the compile reads without saying so, and which of
   *   them were absent before it.
   * @evidence contracts/common.md#principled-implementation The same order rule judges each folder at the one instant that separates the compile from the program; device and inode name the folder afterwards.
   * @evidence contracts/common.md#clear-and-simple-design It walks and judges with the steps settlePaths uses, and returns a plain map.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A link is never listed, because pointing it elsewhere after the compile makes the later reads read other files. A folder that moved during the compile is not listed either.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to ask, why, and what is left out.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat and bigint identities; stamps are compared per device.
   * @evidence contracts/performance.md#efficient-algorithms One metadata request per distinct folder above the files, one per unreported file, and one more for the folder of an absent one.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each compile ends at its own instant.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the map, one short row per folder and file, until the build is recorded.
   */
  export function foldersInPlace(
    files: Iterable<string>,
    references: ReadonlyMap<bigint, bigint>,
    unreported?: { files: Iterable<string>; absent: ReadonlySet<string> },
  ): Map<string, string> {
    const folders = new Map<string, string>();
    const walked = new Set<string>();
    for (const file of files)
      try {
        climb([path.dirname(file)], walked, (location, entry) => {
          const folder = identity(entry);
          if (folder !== null && !movedSince(references, location, entry))
            folders.set(location, folder);
        });
      } catch {
        // The later reading refuses what it cannot reach.
      }
    for (const file of unreported?.files ?? [])
      if (!isAbsent(file)) folders.set(file, UNREPORTED);
      else if (!unreported!.absent.has(file)) {
        const folder = path.dirname(file);
        try {
          const { dev, mtimeNs } = fs.statSync(folder, { bigint: true });
          if (mtimeNs >= mintedFor(references, dev))
            folders.set(file, UNREPORTED);
        } catch {
          folders.set(file, UNREPORTED);
        }
      }
    return folders;
  }

  /**
   * Whether nothing stands at `file`. A path that cannot be asked about is not
   * known to be absent.
   *
   * @param file Absolute path.
   * @evidence contracts/common.md#principled-implementation It is the absence rule a session's own witness follows.
   * @evidence contracts/common.md#clear-and-simple-design One request and one error test.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only native missing-path errors mean absence; existsSync would hide every other failure as one.
   * @evidence contracts/common.md#meaningful-documentation The prose states the answer for a failed request.
   * @evidence contracts/portability.md#os-neutral-implementation Native stat follows a link, so one that leads nowhere is absent, as it is to the compiler.
   * @evidence contracts/performance.md#efficient-algorithms One metadata request.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The answer is that of its instant.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function isAbsent(file: string): boolean {
    try {
      fs.statSync(file);
      return false;
    } catch (error) {
      return missing(error);
    }
  }

  /**
   * A settled session met an input whose stamps do not end before the store's
   * clock reference: it changed after the reference was minted, or it lives on
   * a device the store has no reference for, so its current bytes cannot be
   * shown to be the bytes read before the reference.
   *
   * @evidence contracts/common.md#principled-implementation A distinct error class lets the caller tell an unprovable ordering apart from an unreadable input.
   * @evidence contracts/common.md#clear-and-simple-design One subclass carries the refusal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The refusal is thrown, never turned into a guessed row.
   * @evidence contracts/common.md#meaningful-documentation The prose states both causes.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation An error type touches no native boundary.
   * @evidenceExclude contracts/performance.md#efficient-algorithms An error type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work An error type grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources An error type holds no resource.
   */
  export class UnsettledInput extends Error {
    /**
     * @param message What could not be shown.
     * @param unreferenced Whether the input's device has no reference at all,
     *   which every later compile meets again, rather than a stamp that moved.
     */
    public constructor(
      message: string,
      public readonly unreferenced: boolean,
    ) {
      super(message);
    }
  }

  /**
   * A named rule turning a file's bytes into the hash its rows carry. Records
   * of different codecs never mix.
   *
   * @evidence contracts/common.md#principled-implementation The name enters the record's identity, so a hash is only ever compared with one produced by the same rule.
   * @evidence contracts/common.md#clear-and-simple-design One pair states the rule and its identity; the session needs nothing else from a consumer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The digest receives the exact bytes read inside the metadata bracket.
   * @evidence contracts/common.md#meaningful-documentation Members state identity and input.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type holds no resource.
   */
  export interface Codec {
    /** Stable identity of the rule; part of the record's name. */
    name: string;

    /**
     * Lowercase hexadecimal hash of the file's exact bytes under the rule.
     *
     * @evidence contracts/common.md#principled-implementation The session passes exactly the bytes it read inside the metadata bracket, so the hash describes the proven state.
     * @evidence contracts/common.md#clear-and-simple-design One pure function is all a consumer supplies.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The rule must depend on the bytes alone; nothing else is offered to it.
     * @evidence contracts/common.md#meaningful-documentation The prose states input and output form.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation A member signature performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms A member signature runs no algorithm; implementers state theirs.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work A member signature grants no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A member signature holds no resource.
     */
    digest(bytes: Buffer): string;
  }

  /** A synchronous consumer of selected compiler inputs (#3389). */
  interface Projection {
    needs(file: string, hash: string): boolean;
    take(file: string, bytes: Buffer): void;
  }

  /** SHA-256 of the exact bytes. */
  const RAW: Codec = {
    name: "raw",
    digest: (bytes) => crypto.createHash("sha256").update(bytes).digest("hex"),
  };

  /** Record family in the identity store; one record per subject. */
  const KIND = "runtime-input-content-v3";

  /** Record shape tag; move it when a row's meaning changes. */
  const FORMAT = "ttsc-runtime-input-content-v3";

  /** A file's physical path, metadata signature and raw SHA-256. */
  type StoredRow = [physical: string, signature: string, hash: string];

  /** One record as a session read it, with the rows the session proved. */
  interface Ledger {
    subject: string;
    location: string | undefined;
    known: Map<string, StoredRow>;
    current: Map<string, StoredRow>;
    changed: boolean;
    reused: boolean;
  }

  /** Visit each link and folder on the way to `locations` once, parents first. */
  function climb(
    locations: Iterable<string>,
    walked: Set<string>,
    visit: (location: string, entry: fs.BigIntStats) => void,
  ): void {
    const walk = (location: string): void => {
      const parent = path.dirname(location);
      if (parent === location || walked.has(location)) return;
      walked.add(location);
      walk(parent);
      const entry = fs.lstatSync(location, { bigint: true });
      visit(location, entry);
      // A relative target starts at the physical folder of its link.
      if (entry.isSymbolicLink())
        walk(
          path.resolve(
            fs.realpathSync.native(parent),
            fs.readlinkSync(location),
          ),
        );
    };
    for (const location of locations) walk(location);
  }

  /** Whether a link or folder may have come to `location` since the clock. */
  function movedSince(
    references: ReadonlyMap<bigint, bigint>,
    location: string,
    entry: fs.BigIntStats,
  ): boolean {
    const minted = mintedFor(references, entry.dev);
    if (entry.isSymbolicLink())
      return entry.mtimeNs >= minted || entry.ctimeNs >= minted;
    return (
      entry.ctimeNs >= minted &&
      (entry.mtimeNs < minted ||
        fs.statSync(path.dirname(location), { bigint: true }).mtimeNs >= minted)
    );
  }

  /** The device's clock reference, or the earliest one where it has none. */
  function mintedFor(
    references: ReadonlyMap<bigint, bigint>,
    device: bigint,
  ): bigint {
    return (
      references.get(device) ??
      [...references.values()].reduce((a, b) => (a < b ? a : b))
    );
  }

  /** Marks a file the compile may have read; no folder's identity equals it. */
  const UNREPORTED = "unreported";

  /** The folder itself, wherever it lies; a link has none that counts. */
  function identity(entry: fs.BigIntStats): string | null {
    return entry.isSymbolicLink() ? null : `${entry.dev}:${entry.ino}`;
  }

  /** Write a ledger whose rows changed, or stamp the use of an unchanged one. */
  function publish(
    ledger: Ledger,
    store: PluginContentIdentities.Store | undefined,
    complete: boolean,
  ): void {
    const { subject, location, known, current } = ledger;
    if (location === undefined || store === undefined) return;
    if (!ledger.changed && !(complete && current.size !== known.size)) {
      if (ledger.reused) recordCacheFileUse(location);
      return;
    }
    if (!complete) for (const [file, row] of current) known.set(file, row);
    const rows = complete ? current : known;
    try {
      fs.mkdirSync(path.dirname(location), { recursive: true });
      SourceBuildCacheLayout.replaceCacheMetadataFile(
        location,
        JSON.stringify({
          format: FORMAT,
          version: store.version,
          subject,
          rows: Object.fromEntries(rows),
        } satisfies IRecord),
      );
    } catch {
      // A record is an optimization; the witnesses just read stand.
    }
  }

  interface IRecord {
    format: string;
    version: string;
    subject: string;
    rows: Record<string, StoredRow>;
  }

  /** The metadata signature of a regular file, and whether it is separable. */
  function signature(
    stats: fs.BigIntStats,
    store: PluginContentIdentities.Store | undefined,
  ): PluginContentIdentities.Observation {
    const observation = PluginContentIdentities.statObservation(
      store?.references ?? NO_REFERENCES,
      stats,
    );
    if (observation === undefined)
      throw new Error("Observed compiler input is not a regular file.");
    return observation;
  }

  const NO_REFERENCES: ReadonlyMap<bigint, bigint> = new Map();

  /** Rows of this subject's record; none when it is absent, foreign or torn. */
  function readRecord(
    location: string,
    version: string,
    subject: string,
  ): Map<string, StoredRow> {
    const rows = new Map<string, StoredRow>();
    try {
      const value = JSON.parse(
        fs.readFileSync(location, "utf8"),
      ) as Partial<IRecord>;
      if (
        value.format !== FORMAT ||
        value.version !== version ||
        value.subject !== subject ||
        typeof value.rows !== "object" ||
        value.rows === null
      )
        return rows;
      for (const [file, row] of Object.entries(value.rows))
        if (
          Array.isArray(row) &&
          row.length === 3 &&
          typeof row[0] === "string" &&
          typeof row[1] === "string" &&
          typeof row[2] === "string" &&
          /^[a-f0-9]{64}$/.test(row[2])
        )
          rows.set(file, row as StoredRow);
    } catch {
      rows.clear();
    }
    return rows;
  }

  /** Only native absent-path errors authorize a missing input witness. */
  function missing(error: unknown): boolean {
    return (
      (error as NodeJS.ErrnoException)?.code === "ENOENT" ||
      (error as NodeJS.ErrnoException)?.code === "ENOTDIR"
    );
  }
}
