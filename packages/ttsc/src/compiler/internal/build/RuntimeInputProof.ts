import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  isNetworkPath,
  keepDrive,
} from "../../../internal/pathIdentity/keepDrive";
import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import { HostInputMetadataSignatures } from "../../../plugin/internal/load/HostInputMetadataSignatures";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import { compilerInputTextHash } from "../input/compilerInputTextHash";
import { environmentInputMismatch } from "../input/environmentInputMismatch";
import { listCompilerEntries } from "../input/listCompilerEntries";
import { nativeCompilerInputFilesystem } from "../input/nativeCompilerInputFilesystem";
import { nativeInputPredicateState } from "../input/nativeInputPredicateState";
import { packageManifestProjectionHolds } from "../input/packageManifestProjection";
import { isOutsideRelativePath } from "../isOutsideRelativePath";
import { readProjectConfig } from "../project/readProjectConfig";
import { CompilerRootNames } from "./CompilerRootNames";
import type { RuntimeInputContents } from "./RuntimeInputContents";

/**
 * Replay the compiler and native input witnesses of a completed runtime build.
 * Read predicates keep their original text or raw-byte codec; absence, entry
 * kind, physical target and directory membership remain independent predicates.
 * Failed or unsupported observations withhold reuse.
 *
 * @evidence contracts/common.md#principled-implementation Replay compares generation witnesses with current existence, stat, decoded text, physical identity and directory membership. Native version-one file, optional-file, entry and directory codecs use explicit tags, raw file/link bytes and sorted nul-delimited records. Compiler text strips UTF-8 BOM or decodes even UTF-16LE/BE bytes before SHA-256; host directory presence uses its separate domain marker.
 * @evidence contracts/common.md#clear-and-simple-design Result admission and declared host inputs stay here. Compiler text, directory listings and native predicate bytes share the bundler's readers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown codecs, failed reads and producer proof failures decline admission. Only ENOENT/ENOTDIR prove absence; other physical-resolution errors remain unavailable. Following stat classifies compiler views while lstat retains native link kinds; only the producer private output subtree is excluded.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies generation proof, codec ownership and refusal semantics; private helper comments identify query, byte, decoded-text and null/error boundaries.
 * @evidence contracts/portability.md#os-neutral-implementation Native stat, lstat and realpath retain actual kinds, targets and spellings without case assumptions. POSIX realpath comparisons preserve byte identity, including when older records with decoded replacements must be rejected. Compiler directory entries sort by UTF-8 bytes.
 * @evidence contracts/performance.md#efficient-algorithms Replay visits recorded predicates and their bytes or immediate directory entries rather than unrelated trees. Hashing and BOM decoding cost O(bytes), including a big-endian copy; directory codecs cost O(N log N) sorting plus encoded bytes and link queries. Physical resolution follows native path/link traversal.
 * @evidence contracts/performance.md#reuse-equivalent-work Every retained predicate is observed anew to authorize completed-result reuse. Host capture and admission share the producer codec; no path memo, watcher silence or historical hash independently grants authority.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Read buffers, decoded text, paths and sorted directory members are call-local and have no proof-reader byte or entry cap. Synchronous calls retain no handle, watcher, process or historical population; only returned proof values escape.
 */
export namespace RuntimeInputProof {
  /**
   * Validate result-level host witnesses and every reported compiler predicate.
   * The caller independently proves the selected compiler, project membership
   * and plugin selection; an absent graph alone grants no completeness. Every
   * recorded environment read must still have its value, or remain unset, in
   * `environment`, the environment the build would spawn its plugins under.
   *
   * `observed` carries the declared host inputs the caller's proof observed
   * just before this admission ({@link observeHostInput}); an input it holds is
   * compared with that observation rather than observed again, and any other is
   * observed here.
   *
   * With `compilerReplayed`, the caller replays the result's complete compiler
   * observations itself ({@link replay}). The graph's compiler predicates and
   * its content projection are taken from that same population, so they are not
   * replayed a second time, which would read every source again; native
   * contributor predicates and host witnesses are still validated here.
   *
   * @evidence contracts/common.md#principled-implementation Explicit incomplete observations and any graph failure reject reuse; host paths require both content and physical witnesses, recorded environment reads require their exact value or absence, and rich compiler predicates are replayed under their own codec.
   * @evidence contracts/common.md#clear-and-simple-design One admission pass delegates individual compiler observations and native codecs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing witness fields never become an empty successful observation, a changed environment value is a changed input, and only the caller-owned private output subtree is excluded.
   * @evidence contracts/common.md#meaningful-documentation Native prose identifies result admission and the caller's separate completeness obligations.
   * @evidence contracts/portability.md#os-neutral-implementation Native path resolution anchors producer-relative graph keys, current physical paths come from native realpath, and environmentInputMismatch applies Windows' case-insensitive variable names.
   * @evidence contracts/performance.md#efficient-algorithms Input and predicate populations drive replay; each read hashes its actual bytes and directories sort immediate entry records.
   * @evidence contracts/performance.md#reuse-equivalent-work Generation witnesses, rather than an identity-key match, decide whether a completed build remains reusable; a host input the caller's proof observed just before is compared with that one observation instead of a second one.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Temporary path and predicate records are invocation-owned without retained handles or history.
   */
  export function holds(
    result: TtscBuildResult,
    projectRoot: string,
    emitDir: string,
    environment: NodeJS.ProcessEnv | ((name: string) => string | undefined),
    compilerReplayed = false,
    observed?: ReadonlyMap<string, readonly [string | null, string | null]>,
  ): boolean {
    if (
      result.observationsComplete === false ||
      Object.keys(result.graph?.inputProofFailures ?? {}).length !== 0
    )
      return false;
    if (
      environmentInputMismatch(result.environmentInputs, environment) !==
      undefined
    )
      return false;
    try {
      for (const file of result.hostInputs ?? []) {
        const [currentPhysical, hash] =
          observed?.get(file) ?? observeHostInput(file);
        if (
          !Object.hasOwn(result.hostInputHashes ?? {}, file) ||
          !Object.hasOwn(result.hostInputRealpaths ?? {}, file) ||
          currentPhysical !== result.hostInputRealpaths![file] ||
          hash !== result.hostInputHashes![file]
        )
          return false;
      }
      const graph = result.graph;
      for (const [name, observed] of Object.entries(
        graph?.inputObservations ?? {},
      )) {
        // Compiler replay already covered the graph's compiler predicates.
        if (compilerReplayed && observed.nativePredicates === undefined)
          continue;
        const file = path.resolve(projectRoot, name);
        if (!isOutsideRelativePath(path.relative(emitDir, file))) continue;
        if (
          !observationHolds(
            file,
            compilerReplayed
              ? { nativePredicates: observed.nativePredicates }
              : observed,
          )
        )
          return false;
      }
      for (const [name, expected] of Object.entries(
        compilerReplayed ? {} : (graph?.inputHashes ?? {}),
      )) {
        if (Object.hasOwn(graph?.inputObservations ?? {}, name)) continue;
        const file = path.resolve(projectRoot, name);
        const place = graph?.inputRealpaths?.[name];
        if (place === undefined || !compilerPlaceHolds(file, place))
          return false;
        let current: string | null = null;
        try {
          if (fs.statSync(file).isFile())
            current = compilerInputTextHash(fs.readFileSync(file));
        } catch (error) {
          if (!missing(error)) return false;
        }
        if (current !== expected) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Observe a declared host input under its existing raw-file or directory-kind
   * codec. Descriptor resolution can declare directories as presence inputs;
   * those are distinct from compiler source reads and directory enumeration.
   * Native identity and metadata bracket existing inputs; a directory is
   * bracketed by its identity alone, since the entries it holds are not
   * observed (`HostInputMetadataSignatures.identity`). An absent lexical entry
   * needs one lstat. A link still needs its target checked separately. A file
   * with the reserved directory digest cannot supply a host proof.
   *
   * @param file The declared input.
   * @param reads How the bytes and the physical place of a file are read. A
   *   caller that wraps one can act between the two stats. Defaults to the
   *   actual reads.
   * @returns The physical place and the hash, or two `null` for an absent
   *   input.
   * @throws When the input changes meanwhile, or has no supported kind.
   * @evidence contracts/common.md#principled-implementation Raw file bytes and the existing ttsc:host-input:directory domain marker reproduce the descriptor/native host-input contract, with physical identity and the metadata that witnesses the observed fact checked before and after.
   * @evidence contracts/common.md#clear-and-simple-design One observer supplies the same declared-host codec to input capture and retained-result admission, independently of compiler text and enumeration predicates.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only ENOENT/ENOTDIR establish absence; unsupported entry kinds, read failures and changing witnesses refuse reuse instead of becoming empty content.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes directory presence from directory membership, states the producer codec and explains failure semantics.
   * @evidence contracts/portability.md#os-neutral-implementation Native following stat, realpath and byte reads retain actual host links and physical spellings without OS-name or separator guesses.
   * @evidence contracts/performance.md#efficient-algorithms An absent lexical entry uses one lstat and no realpath. Present input metadata serves the opening bracket, with following stat for links. File observations hash their actual bytes and directory presence uses a shared marker.
   * @evidence contracts/performance.md#reuse-equivalent-work Capture and admission share the producer's codec, but every invocation observes current witnesses and retains no path-only truth.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Read buffers and stat records are call-local; synchronous filesystem calls leave no retained handle or watcher.
   */
  export function observeHostInput(
    file: string,
    reads: {
      content?(file: string): Buffer | undefined;
      place?(file: string): string | null;
    } = {},
  ): readonly [string | null, string | null] {
    const content = reads.content ?? RuntimeFilesystem.readObservedRegularFile;
    const place = reads.place ?? hostPlace;
    let entry: fs.BigIntStats | undefined;
    try {
      entry = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    } catch (error) {
      // lstatSync still throws ENOTDIR for a regular-file parent on POSIX.
      if (!missing(error)) throw error;
    }
    if (entry === undefined) return [null, null];
    const beforePhysical = place(file);
    let before = entry;
    try {
      if (entry.isSymbolicLink()) before = fs.statSync(file, { bigint: true });
    } catch (error) {
      if (!missing(error)) throw error;
      if (beforePhysical !== null || place(file) !== null)
        throw new Error("Host input changed during absence observation.");
      return [null, null];
    }
    if (!before.isFile() && !before.isDirectory())
      throw new Error("Unsupported runtime host input kind.");
    let hash: string;
    if (before.isDirectory()) {
      hash = DIRECTORY_HASH;
    } else {
      const bytes = content(file);
      if (bytes === undefined)
        throw new Error("Host input changed kind during observation.");
      hash = digest(bytes);
      if (hash === DIRECTORY_HASH)
        throw new Error("Host file has the reserved directory digest.");
    }
    const after = fs.statSync(file, { bigint: true });
    if (
      HostInputMetadataSignatures.identity(before) !==
        HostInputMetadataSignatures.identity(after) ||
      beforePhysical !== place(file)
    )
      throw new Error("Host input changed during observation.");
    return [beforePhysical, hash];
  }

  /**
   * Replay a compiler's complete filesystem observations against the disk and
   * name the first path whose answer moved, or `undefined` when every predicate
   * still holds.
   *
   * The population is every question the compiler asked while it built one
   * result (`TtscBuildResult.compilerObservations`). When each still has its
   * recorded answer, compiling again would load the same configuration, root
   * files, resolved modules and source text, so the stored result stands
   * without running the compiler (samchon/ttsc#1852). An added root appears as
   * a changed directory listing, a new higher-priority resolution candidate as
   * a file that now exists, an edit as a changed text hash.
   *
   * A read file's text hash comes from `contents`, which proves an unchanged
   * file from its metadata and reads only one that moved. A `package.json` read
   * as package metadata whose text moved still holds when the members the
   * compiler reads hash as recorded in `manifests`; the producer records no
   * projection for one the Program imports as a JSON module, whose whole text
   * is checked and emitted. Paths inside `excluded`, the producer's own private
   * output root, are not inputs.
   *
   * @param observations The stored result's complete observation population.
   * @param excluded The private output root of the build that produced it.
   * @param contents An open content session using {@link textCodec}.
   * @param first Paths to ask before the others, such as those that moved in
   *   earlier proofs of the same build. The rest are asked in the order most
   *   likely to find a moved answer early: read files outside installed
   *   packages, other read files, then everything else.
   * @param manifests The result's `manifestProjections`, if any.
   * @evidence contracts/common.md#principled-implementation Equal answers to every recorded compiler question reproduce the compiler's inputs; each predicate kind is compared under the codec it was recorded in, and any unobservable state is a moved answer.
   * @evidence contracts/common.md#clear-and-simple-design One pass visits the population; the content session owns byte reuse and this function owns predicate comparison.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No predicate is skipped for a recognized path or kind; only the producer's private output subtree is excluded, and native-codec predicates, which a compiler population never carries, refuse the replay.
   * @evidence contracts/common.md#meaningful-documentation Native prose states why the population is sufficient, how each kind of change surfaces, and the exclusion.
   * @evidence contracts/portability.md#os-neutral-implementation Following stat classifies as the compiler's view does; physical paths come from the session's native resolution, with a per-path native resolution before any difference is declared, so a case or short-name spelling is not mistaken for a retarget.
   * @evidence contracts/performance.md#efficient-algorithms Each predicate needs metadata and each listing one enumeration. Changed manifests share one byte read with their projection. A stored digest that differs from the build needs one verified read for projection.
   * @evidence contracts/performance.md#reuse-equivalent-work A stored result is reused under equal answers to the questions that produced it, the same condition under which the compiler itself would rebuild it identically.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Enumeration lists and resolved directories are call-local; the session keeps its own rows and no handle is retained.
   */
  export function replay(
    observations: Readonly<
      Record<string, ITtscCompilerTransformation.IInputObservation>
    >,
    excluded: string,
    contents: RuntimeInputContents.Session,
    first: readonly string[] = [],
    manifests?: Readonly<Record<string, string>>,
  ): string | undefined {
    const steps = replaySteps(
      observations,
      excluded,
      contents,
      first,
      manifests,
    );
    for (;;) {
      const next = steps.next();
      if (next.done === true) return next.value;
    }
  }

  /**
   * Yield every 256 steps while grouping and checking inputs. A launcher can
   * stop the proof when its program ends (samchon/ttsc#1859).
   *
   * @evidence contracts/common.md#principled-implementation The same predicates in the same order as replay; batching changes when they are asked, not their answers.
   * @evidence contracts/common.md#clear-and-simple-design replay drains this generator, so one body serves both.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The answer exists only when the generator completes; a stopped replay proves nothing.
   * @evidence contracts/common.md#meaningful-documentation The prose states the batch size and why it exists.
   * @evidence contracts/portability.md#os-neutral-implementation As replay.
   * @evidence contracts/performance.md#efficient-algorithms Enumerate names once. Only installed reads and lower priority predicates need a second visit. Classification and replay both count toward each batch.
   * @evidence contracts/performance.md#reuse-equivalent-work As replay.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Keep path and value references for deferred predicates without allocating an entry tuple for each input. The caller owns the content session.
   */
  export function* replaySteps(
    observations: Readonly<
      Record<string, ITtscCompilerTransformation.IInputObservation>
    >,
    excluded: string,
    contents: RuntimeInputContents.Session,
    first: readonly string[] = [],
    manifests?: Readonly<Record<string, string>>,
  ): Generator<void, string | undefined> {
    // The first moved answer ends the replay, so the questions most likely to
    // have moved are asked first: paths that moved in earlier proofs, since
    // an edited file is usually edited again, then the files the compiler read
    // outside installed packages, which are what a user edits, then the other
    // files it read, and last the candidates it found absent. The order
    // changes no answer, only how soon a moved one is found.
    const hinted = new Set(first);
    const queue = () => ({
      names: [] as string[],
      values: [] as ITtscCompilerTransformation.IInputObservation[],
    });
    const priority = queue();
    const all = queue();
    const installed = queue();
    const remaining = queue();
    let visited = 0;
    try {
      // One repeated edit needs no enumeration. Multiple hints retain the
      // original observation order, independently of their recency (#3142).
      if (hinted.size === 1) {
        const file = first[0]!;
        if (Object.prototype.propertyIsEnumerable.call(observations, file))
          priority.names.push(file);
      } else if (hinted.size > 1) {
        all.names = Object.keys(observations);
        for (const file of all.names) {
          if (++visited % 256 === 0) yield;
          if (hinted.has(file)) priority.names.push(file);
        }
      }
      for (const group of [priority, all, installed, remaining]) {
        if (group === all && hinted.size <= 1)
          all.names = Object.keys(observations);
        for (let index = 0; index < group.names.length; index++) {
          const file = group.names[index]!;
          if (group === all && hinted.size && hinted.has(file)) continue;
          if (++visited % 256 === 0) yield;
          const observed = group.values[index] ?? observations[file]!;
          if (group === all) {
            const later =
              observed.readFile?.ok !== true
                ? remaining
                : /[\\/]node_modules[\\/]/.test(file)
                  ? installed
                  : undefined;
            if (later !== undefined) {
              later.names.push(file);
              later.values.push(observed);
              continue;
            }
          }
          if (!isOutsideRelativePath(path.relative(excluded, file))) continue;
          if (observed.nativePredicates !== undefined) return file;
          let kind: "file" | "directory" | "missing" = "missing";
          // The session's witness of a file the compiler read is itself one
          // metadata request that refuses anything but a regular file, so a read
          // observation needs no stat of its own; every other one asks once,
          // without building an error for a path that is absent, most of the
          // candidates a resolution tried (samchon/ttsc#1859).
          let row: RuntimeInputContents.Row | undefined;
          let equivalent = false;
          if (observed.readFile?.ok === true) {
            const expected = observed.readFile.hash;
            const projection = manifests?.[file];
            row = contents.observe(
              [file],
              projection === undefined
                ? undefined
                : {
                    needs: (_, hash) => hash !== expected,
                    take: (_, bytes) => {
                      equivalent = packageManifestProjectionHolds(
                        bytes,
                        projection,
                      );
                    },
                  },
            )[0]!;
            if (row[1] !== null) kind = "file";
          } else {
            const stat = fs.statSync(file, { throwIfNoEntry: false });
            if (stat !== undefined)
              kind = stat.isDirectory() ? "directory" : "file";
          }
          if (
            (observed.fileExists !== undefined &&
              observed.fileExists !== (kind === "file")) ||
            (observed.directoryExists !== undefined &&
              observed.directoryExists !== (kind === "directory")) ||
            (observed.stat !== undefined && observed.stat !== kind)
          )
            return file;
          // The session's row carries the file's physical path with its hash.
          if (observed.readFile !== undefined) {
            if (observed.readFile.ok) {
              if (
                kind !== "file" ||
                (row![2] !== observed.readFile.hash && !equivalent)
              )
                return file;
            } else if (kind === "file") return file;
          }
          if (observed.realpath !== undefined) {
            if (!observed.realpath.ok) {
              if (kind !== "missing") return file;
            } else if (kind === "missing") {
              // The compiler's filesystem answers a path it cannot resolve
              // with the requested spelling, so a missing path still holds
              // when it was answered that way.
              if (path.resolve(observed.realpath.path) !== path.resolve(file))
                return file;
            } else if (
              ((row?.[1] ?? null) !== observed.realpath.path ||
                (process.platform !== "win32" &&
                  observed.realpath.path.includes("\ufffd"))) &&
              !compilerPlaceHolds(file, observed.realpath.path)
            )
              return file;
          }
          if (
            observed.accessibleEntries !== undefined &&
            !entriesHold(
              file,
              observed.accessibleEntries,
              observed.rootExtensions,
              observed.directoryLinks,
            )
          )
            return file;
          if (
            observed.sourceRoot !== undefined &&
            currentSourceRoot(file) !== observed.sourceRoot
          )
            return file;
        }
      }
      return undefined;
    } catch {
      return "";
    }
  }

  /**
   * The content codec of a compiler's read observations: SHA-256 of the text
   * the compiler host returned, with a UTF-8 byte-order mark removed and UTF-16
   * decoded, as the producer hashes it. Its name keeps these records apart from
   * raw-byte ones, so the two kinds of hash are never compared. The replay,
   * which owns this codec's use, states its grounds.
   */
  export const textCodec: RuntimeInputContents.Codec = {
    name: "compiler-text",
    digest: compilerInputTextHash,
  };

  /** Compare a recorded directory listing with the compiler's current view. */
  function entriesHold(
    file: string,
    recorded: { directories: string[]; files: string[] },
    extensions: readonly string[] | undefined,
    directoryLinks: readonly string[] | undefined,
  ): boolean {
    const links = directoryLinks === undefined ? undefined : [];
    const listed = listCompilerEntries(file, undefined, links);
    if (
      directoryLinks !== undefined &&
      (listed === undefined || !stringListsEqual(links!, directoryLinks))
    )
      return false;
    const current = listed ?? { directories: [], files: [] };
    return (
      stringListsEqual(current.directories, recorded.directories) &&
      stringListsEqual(
        CompilerRootNames.select(current.files, extensions),
        recorded.files,
      )
    );
  }

  function stringListsEqual(
    left: readonly string[],
    right: readonly string[],
  ): boolean {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (left[index] !== right[index]) return false;
    }
    return true;
  }

  /** Compare recorded predicates with the current compiler and native views. */
  function observationHolds(
    file: string,
    observed: ITtscCompilerTransformation.IInputObservation,
  ): boolean {
    for (const predicate of observed.nativePredicates ?? []) {
      if (predicate.version !== 1 || !predicate.identityStable) return false;
      const current = nativeInputPredicateState(
        file,
        predicate.kind,
        nativeView,
        {
          realpath: (value) => value === predicate.realpath,
        },
      );
      if (current === undefined || current.digest !== predicate.digest)
        return false;
    }
    if (
      observed.fileExists !== undefined ||
      observed.directoryExists !== undefined ||
      observed.stat !== undefined ||
      observed.readFile !== undefined
    ) {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      const kind =
        stat === undefined
          ? "missing"
          : stat.isDirectory()
            ? "directory"
            : "file";
      if (
        (observed.fileExists !== undefined &&
          observed.fileExists !== (kind === "file")) ||
        (observed.directoryExists !== undefined &&
          observed.directoryExists !== (kind === "directory")) ||
        (observed.stat !== undefined && observed.stat !== kind)
      )
        return false;
      if (observed.readFile !== undefined) {
        let hash: string | null = null;
        try {
          if (kind !== "directory")
            hash = compilerInputTextHash(fs.readFileSync(file));
        } catch {
          // The compiler read failed.
        }
        if (
          observed.readFile.ok ? hash !== observed.readFile.hash : hash !== null
        )
          return false;
      }
    }
    if (observed.realpath !== undefined) {
      if (
        !compilerPlaceHolds(
          file,
          observed.realpath.ok ? observed.realpath.path : null,
        )
      )
        return false;
    }
    return (
      (observed.accessibleEntries === undefined ||
        entriesHold(
          file,
          observed.accessibleEntries,
          observed.rootExtensions,
          observed.directoryLinks,
        )) &&
      (observed.sourceRoot === undefined ||
        currentSourceRoot(file) === observed.sourceRoot)
    );
  }

  /** The derived source root of `file`, using the config chain it extends. */
  function currentSourceRoot(file: string): string | undefined {
    try {
      const project = readProjectConfig({
        cwd: path.dirname(file),
        tsconfig: file,
        reference: true,
      });
      return CompilerRootNames.sourceRoot(
        project.configPaths,
        (config) => project.configFiles!.get(config)!,
        project.rootSelection,
      );
    } catch {
      return undefined;
    }
  }

  const nativeView = {
    ...nativeCompilerInputFilesystem,
    realpath: RuntimeFilesystem.realpathWitness,
  };

  /** The place a host input's record names, with null only for its absence. */
  function hostPlace(file: string): string | null {
    try {
      return RuntimeFilesystem.hostInputRealpath(file);
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }

  /**
   * Whether the compiler would still name the place of a file `answered`, with
   * null for a file that is absent.
   *
   * TypeScript opens no network path. Where Windows names a share, its
   * `realpath` therefore answers the path it was asked, also through a link
   * (`osFSRealpath` in `internal/vfs/osvfs`). A host that resolves the link
   * itself names the drive instead, and both answers hold.
   *
   * @param realpath Names the place as Windows does, or null for an absent
   *   file; the actual lookup by default.
   * @param platform The system the paths belong to; the running one by default.
   * @evidence contracts/common.md#principled-implementation The rule for a share is the one of the compiler's own filesystem, and any other place is compared as it is.
   * @evidence contracts/common.md#clear-and-simple-design Every replay of a compiler's place asks this one predicate.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The asked path is accepted only while the file exists on a share. A moved local link still fails.
   * @evidence contracts/common.md#meaningful-documentation States why the compiler answers an asked path and names its source.
   * @evidence contracts/portability.md#os-neutral-implementation Only Windows answers with a share, and its path rules are used explicitly.
   * @evidence contracts/performance.md#efficient-algorithms One lookup, and more only for a file on a share.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current filesystem.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate retains nothing.
   */
  export function compilerPlaceHolds(
    file: string,
    answered: string | null,
    realpath: (file: string) => string | null = hostPlace,
    platform: NodeJS.Platform = process.platform,
  ): boolean {
    const physical = realpath(file);
    if (physical === answered) return true;
    return (
      platform === "win32" &&
      physical !== null &&
      answered !== null &&
      isNetworkPath(physical) &&
      (path.win32.resolve(answered) === path.win32.resolve(file) ||
        keepDrive(
          file,
          physical,
          (folder) => realpath(folder) ?? "",
          platform,
        ) === answered)
    );
  }

  /** Classify only native absent-path errors. */
  function missing(error: unknown): boolean {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    );
  }

  const DIRECTORY_HASH = digest("ttsc:host-input:directory\0");

  /** SHA-256 of supplied text or raw bytes. */
  function digest(bytes: string | Buffer): string {
    return crypto.createHash("sha256").update(bytes).digest("hex");
  }
}
