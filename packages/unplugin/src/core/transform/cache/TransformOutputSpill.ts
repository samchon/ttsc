import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ITtscCompilerTransformation } from "ttsc";
import { OwnedTempDirectory } from "ttsc/internal/owned-temp";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import type { TtscTransformedOutput } from "../envelope/TtscTransformedOutput";
import { SharedCompilePayloads } from "../session/SharedCompilePayloads";
import { createTransformScratchDirectory } from "../tsconfig/createTransformScratchDirectory";
import { GenerationAuthority } from "./GenerationAuthority";
import type { TtscCachedProjectTransform } from "./TtscCachedProjectTransform";

/**
 * Keep large successful transform payloads in a generation-owned file.
 *
 * The compiler envelope keeps output keys for membership and identity proof.
 * Delivery reads the selected key's code and map from one indexed byte range.
 * Small generations and failed scratch allocation keep their original bytes.
 *
 * A result joined from a resident answer of differences keeps the previous
 * result's lazy reads for its unchanged modules (samchon/ttsc#2162). Each file
 * therefore counts the results that read from it, and closes when the last of
 * them is released; a later spill writes only the modules its result holds in
 * memory.
 *
 * @evidence contracts/common.md#principled-implementation Only an accepted whole-project result is stored. All entries are written before its payload strings are released. A producer key selects its original text and map together.
 * @evidence contracts/common.md#clear-and-simple-design One file, descriptor and range index belong to the immutable generation. Dev-server and Metro delivery use the same lookup and eviction owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unavailable scratch storage keeps the original in-memory result. A broken range cannot be returned as a successful empty module.
 * @evidence contracts/common.md#meaningful-documentation The comments identify the proof retained, admission, the serialized payload and its ownership.
 * @evidence contracts/portability.md#os-neutral-implementation The qualified installation cache is preferred, with the existing project-safe scratch creator as fallback. Exclusive creation and a held descriptor bind reads to the same file, whether the filesystem allows immediate unlink or needs a live name.
 * @evidence contracts/performance.md#efficient-algorithms Admission sums string lengths and map fields. Spill writes one module at a time, indexed by producer key. One delivery reads and parses only that module's code and map.
 * @evidence contracts/performance.md#reuse-equivalent-work The cached generation keeps its existing proof and output keys. No recompilation or whole-project deserialization is required to deliver a spilled module.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One open descriptor and one range per output survive per spilled generation. An unlinked file is reclaimed when its descriptor closes, including on abrupt process death. Named scratch receives unlink on eviction and normal worker exit. What a failed removal or an abrupt exit leaves lies in a directory that names its process, and a later process collects it (`OwnedTempDirectory`). The producer's initial envelope still exists in memory and no module-size cap is imposed.
 */
export namespace TransformOutputSpill {
  const threshold = 8 * 1024 * 1024;
  const writeFile = promisify(fs.writeFile);
  const DEFAULT_SPILL_STORAGE: SpillStorage = {
    openSync: fs.openSync,
    writeFile,
    readSync: fs.readSync,
    closeSync: fs.closeSync,
    unlinkSync: fs.unlinkSync,
    rmdirSync: fs.rmdirSync,
  };
  const live = new Set<Spill>();
  const generations = new WeakMap<ITtscCompilerTransformation, Spill>();
  /** The file each lazy read installed by {@link retain} reads from. */
  const readers = new WeakMap<object, Spill>();
  /** The files a result reads from, own and inherited, each counted once. */
  const held = new WeakMap<ITtscCompilerTransformation, Set<Spill>>();
  const dropped: Abandonments = new FinalizationRegistry<() => void>((end) =>
    end(),
  );

  interface Spill {
    descriptor: number;
    directory?: string;
    file?: string;
    entries: Map<string, { offset: number; size: number }>;
    /** Results that read from this file. */
    holders: number;
    storage: SpillStorage;
  }

  /**
   * Count `result` as a reader of every file its lazy reads come from: the
   * entries a resident join carried over from an earlier result. Idempotent.
   *
   * @evidence contracts/common.md#principled-implementation A carried read is recognized by its own function, so only reads this owner installed count.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the result's modules.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No text is read; a value entry is left to retain.
   * @evidence contracts/common.md#meaningful-documentation The summary says which files are counted.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No file is touched.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the modules, reading only property descriptors.
   * @evidence contracts/performance.md#reuse-equivalent-work Carried modules keep their file instead of being written again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each count ends with release or with the result's collection.
   */
  export function adopt(
    result: ITtscCompilerTransformation,
    abandonments: Abandonments = dropped,
  ): void {
    if (result.type !== "success" || held.has(result)) return;
    const spills = new Set<Spill>();
    for (const key of Object.keys(result.typescript)) {
      const get = Object.getOwnPropertyDescriptor(result.typescript, key)?.get;
      const spill = get === undefined ? undefined : readers.get(get);
      if (spill === undefined || !live.has(spill)) continue;
      spills.add(spill);
    }
    for (const spill of spills) spill.holders += 1;
    held.set(result, spills);
    abandonments.register(result, endOf(spills), spills);
  }

  /**
   * Keep a predecessor's files open after generation disposal until its release
   * callback runs or is collected with the abandoned cache.
   *
   * @evidence contracts/common.md#principled-implementation The pin counts as one more reader of each file.
   * @evidence contracts/common.md#clear-and-simple-design A returned function ends exactly this pin.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Calling the function twice ends the pin once.
   * @evidence contracts/common.md#meaningful-documentation The summary states the holder it serves.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No file is touched.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the result's files.
   * @evidence contracts/performance.md#reuse-equivalent-work The next result inherits the open files.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Explicit release unregisters the callback before decrementing counts. Collection of an abandoned callback can release the same counts without retaining the cache.
   */
  export function pin(
    result: ITtscCompilerTransformation,
    abandonments: Abandonments = dropped,
  ): () => void {
    adopt(result, abandonments);
    const files = held.get(result);
    if (!files?.size) return () => {};
    const spills = new Set(files);
    for (const spill of spills) spill.holders += 1;
    // A predecessor cache may disappear without an explicit reset (#2192).
    // Its pin has an independent lifetime from the original result.
    const unpin = () => {
      if (abandonments.unregister(spills)) releaseAll(spills);
    };
    abandonments.register(unpin, endOf(spills), spills);
    return unpin;
  }

  /**
   * Replace payload values with lazy reads after a complete write.
   *
   * @evidence contracts/common.md#principled-implementation Accepted output is written before the original values are replaced. Losing the cache owner stops further writes and leaves the result unchanged.
   * @evidence contracts/common.md#clear-and-simple-design One range index coordinates delivery and lazy reads of the envelope fields.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts File acquisition or write failure leaves the original result usable.
   * @evidence contracts/common.md#meaningful-documentation The comment states when original values can be released.
   * @evidence contracts/portability.md#os-neutral-implementation Qualified scratch paths and exclusive open use native filesystem semantics.
   * @evidence contracts/performance.md#efficient-algorithms A size scan avoids encoding small results. Large results write and index one module at a time.
   * @evidence contracts/performance.md#reuse-equivalent-work Generation proof and output keys survive. Reads reuse the completed write.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Lazy fields and a descriptor survive until disposal, collection or worker exit. Temporary encoding scales with the largest module.
   */
  export async function retain(
    cached: TtscCachedProjectTransform,
    ownsGeneration: () => boolean,
    storage: SpillStorage = DEFAULT_SPILL_STORAGE,
  ): Promise<void> {
    const { result } = cached;
    adopt(result);
    const files = held.get(result);
    if (
      files === undefined ||
      result.type !== "success" ||
      !GenerationAuthority.isReusable(cached) ||
      generations.has(result)
    )
      return;

    // Modules carried from an earlier result already live in its file, and
    // those of an adopted one in the shared store (samchon/ttsc#2313).
    const keys = Object.keys(result.typescript).filter((key) => {
      const get = Object.getOwnPropertyDescriptor(result.typescript, key)?.get;
      return (
        (get === undefined || !readers.has(get)) &&
        !SharedCompilePayloads.owns(result.typescript, key)
      );
    });
    let characters = 0;
    for (const key of keys) {
      characters += result.typescript[key]!.length;
      const map = ownMap(result, key);
      if (map !== undefined) {
        characters += map.mappings.length;
        for (const field of [map.names, map.sources, map.sourcesContent ?? []])
          for (const text of field) characters += text?.length ?? 0;
      }
      if (characters >= threshold) break;
    }
    if (characters < threshold || !ownsGeneration()) return;

    let directory: string | undefined;
    let spill: Spill;
    try {
      directory = allocate(cached.projectRoot);
      const file = path.join(directory, "outputs");
      spill = {
        descriptor: storage.openSync(file, "wx+"),
        directory,
        file,
        entries: new Map(),
        holders: 1,
        storage,
      };
    } catch {
      if (directory !== undefined) remove(storage, directory);
      return;
    }
    unlinkOnClose(spill);
    try {
      let offset = 0;
      for (const key of keys) {
        const payload = JSON.stringify({
          code: result.typescript[key],
          map: ownMap(result, key),
        });
        const size = Buffer.byteLength(payload);
        await storage.writeFile(spill.descriptor, payload, "utf8");
        if (held.get(result) !== files || !ownsGeneration()) {
          close(spill);
          return;
        }
        spill.entries.set(key, { offset, size });
        offset += size;
      }
    } catch {
      close(spill);
      return;
    }

    registerExitHook();
    live.add(spill);
    generations.set(result, spill);
    files.add(spill);
    // Keep the envelope readable through the public cache. Internal delivery
    // uses the shared reader directly to avoid a second read for the map.
    for (const key of keys) {
      const read = lazyReads(spill, key);
      readers.set(read.code, spill);
      Object.defineProperty(result.typescript, key, {
        configurable: true,
        enumerable: true,
        get: read.code,
      });
      if (
        result.sourceMaps !== undefined &&
        Object.hasOwn(result.sourceMaps, key)
      )
        Object.defineProperty(result.sourceMaps, key, {
          configurable: true,
          enumerable: true,
          get: read.map,
        });
    }
  }

  /**
   * The lazy reads of one spilled module.
   *
   * Joined descriptors outlive their producer (#2192). Functions of one scope
   * share every variable any of them captures, so these are created in a scope
   * that holds the file and the key alone. Created inside `retain`, they would
   * keep the whole earlier result once another callback there names it.
   */
  function lazyReads(spill: Spill, key: string) {
    return {
      code: (): string => readEntry(spill, key).code,
      map: () => readEntry(spill, key).map,
    };
  }

  /**
   * Read one spilled module, or return undefined for an in-memory generation.
   *
   * @evidence contracts/common.md#principled-implementation The producer key locates code and its own optional map.
   * @evidence contracts/common.md#clear-and-simple-design One positional loop handles partial reads and decodes one payload.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Truncated and disposed data cannot be delivered as empty source.
   * @evidence contracts/common.md#meaningful-documentation The comment distinguishes absent storage from a spilled module.
   * @evidence contracts/portability.md#os-neutral-implementation Native descriptor offsets avoid reconstructing output paths.
   * @evidence contracts/performance.md#efficient-algorithms One lookup and reading and decoding the requested module.
   * @evidence contracts/performance.md#reuse-equivalent-work Every delivery shares the stored bytes and range index.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The reader retains no buffered module. The returned value belongs to delivery.
   */
  export function read(
    result: ITtscCompilerTransformation.ISuccess,
    key: string,
  ): TtscTransformedOutput | undefined {
    const get = Object.getOwnPropertyDescriptor(result.typescript, key)?.get;
    const spill = get === undefined ? undefined : readers.get(get);
    return spill === undefined ? undefined : readEntry(spill, key);
  }

  function readEntry(spill: Spill, key: string): TtscTransformedOutput {
    const entry = spill.entries.get(key);
    if (entry === undefined)
      throw new Error("ttsc: missing spilled module " + key);
    const bytes = Buffer.allocUnsafe(entry.size);
    let written = 0;
    while (written < bytes.length) {
      const count = spill.storage.readSync(
        spill.descriptor,
        bytes,
        written,
        bytes.length - written,
        entry.offset + written,
      );
      if (count === 0) throw new Error("ttsc: truncated spilled module " + key);
      written += count;
    }
    return JSON.parse(bytes.toString("utf8")) as TtscTransformedOutput;
  }

  /**
   * End the result's reads, even if another reference keeps the envelope alive.
   * Each file it read from closes once no other result or pin reads from it.
   *
   * @evidence contracts/common.md#principled-implementation A file stops serving only when its last reader is released, before close and removal are attempted.
   * @evidence contracts/common.md#clear-and-simple-design Explicit, finalizer and worker exit cleanup all retire the same live entry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Closed storage cannot replay an empty answer.
   * @evidence contracts/common.md#meaningful-documentation The comment states ownership independently of reachability.
   * @evidence contracts/portability.md#os-neutral-implementation Closing releases the native descriptor and removes any named fallback file.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the files the result reads from; no file is read.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated release ends each count once and performs no second native close.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The finalizer is canceled and the descriptor closed once. Failed native removal keeps no pending job.
   */
  export function release(result: ITtscCompilerTransformation): void {
    const spills = held.get(result);
    if (spills !== undefined) {
      held.delete(result);
      dropped.unregister(spills);
      releaseAll(spills);
    }
  }

  /**
   * What to run once the owner of a count was collected. It is created here, in
   * a scope that holds the files alone. A function that reached the owner would
   * keep it alive, and the engine would never report it.
   */
  function endOf(spills: ReadonlySet<Spill>): () => void {
    return () => releaseAll(spills);
  }

  /** End one reader of each file, closing a file no reader is left on. */
  function releaseAll(spills: Iterable<Spill>): void {
    for (const spill of spills) {
      spill.holders -= 1;
      if (spill.holders <= 0) retire(spill);
    }
  }

  let exitHookRegistered = false;

  /**
   * Close every live file when the process exits. The hook lives as long as the
   * process, so it is created here, away from the scope of any result.
   */
  function registerExitHook(): void {
    if (exitHookRegistered) return;
    exitHookRegistered = true;
    process.once("exit", () => {
      for (const entry of live) retire(entry);
    });
  }

  function retire(spill: Spill): void {
    if (!live.delete(spill)) return;
    close(spill);
  }

  function ownMap(result: ITtscCompilerTransformation.ISuccess, key: string) {
    return result.sourceMaps !== undefined &&
      Object.hasOwn(result.sourceMaps, key)
      ? result.sourceMaps[key]
      : undefined;
  }

  function allocate(project: string): string {
    const installation = systemTempOutsideProject.installationTemp(project);
    if (installation !== undefined) {
      try {
        return OwnedTempDirectory.create("ttsc-transform-", installation);
      } catch {
        // Read-only or exhausted installations can use qualified system temp.
      }
    }
    return createTransformScratchDirectory(project);
  }

  function unlinkOnClose(spill: Spill): void {
    // Try while the file is still empty. If the filesystem supports this,
    // process death can leave neither visible bytes nor a file to reclaim.
    try {
      spill.storage.unlinkSync(spill.file!);
      delete spill.file;
      const directory = spill.directory!;
      spill.storage.rmdirSync(directory);
      OwnedTempDirectory.forget(directory);
      delete spill.directory;
    } catch {
      // A named file still provides disk storage on filesystems that refuse.
    }
  }

  function close(spill: Spill): void {
    spill.entries.clear();
    try {
      spill.storage.closeSync(spill.descriptor);
    } catch {
      // Attempt removal even if the native close failed.
    }
    if (spill.directory !== undefined)
      remove(spill.storage, spill.directory, spill.file);
  }

  function remove(
    storage: SpillStorage,
    directory: string,
    file?: string,
  ): void {
    try {
      if (file !== undefined) storage.unlinkSync(file);
    } catch {
      // The disk cache is optional. A failed unlink must not skip releasing
      // the directory and its renewal claim.
    }
    OwnedTempDirectory.release(directory, { recursive: false });
  }
}

/**
 * Tells of an owner that was collected without a release, by running what was
 * registered for it. A `FinalizationRegistry` of the engine by default.
 */
type Abandonments = Pick<
  FinalizationRegistry<() => void>,
  "register" | "unregister"
>;

/** Filesystem boundary for spilled output descriptors and temporary cleanup. */
type SpillStorage = {
  openSync: (file: string, flags: string) => number;
  writeFile: (
    descriptor: number,
    payload: string,
    encoding: BufferEncoding,
  ) => Promise<void>;
  readSync: (
    descriptor: number,
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ) => number;
  closeSync: (descriptor: number) => void;
  unlinkSync: (file: string) => void;
  rmdirSync: (directory: string) => void;
};
