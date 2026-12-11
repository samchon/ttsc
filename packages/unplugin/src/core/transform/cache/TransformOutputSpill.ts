import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ITtscCompilerTransformation } from "ttsc";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import type { TtscTransformedOutput } from "../envelope/TtscTransformedOutput";
import { createTransformScratchDirectory } from "../tsconfig/createTransformScratchDirectory";
import type { TtscCachedProjectTransform } from "./TtscCachedProjectTransform";

/**
 * Keep large successful transform payloads in a generation-owned file.
 *
 * The compiler envelope keeps output keys for membership and identity proof.
 * Delivery reads the selected key's code and map from one indexed byte range.
 * Small generations and failed scratch allocation keep their original bytes.
 *
 * @evidence contracts/common.md#principled-implementation Only an accepted whole-project result is stored. All entries are written before its payload strings are released. A producer key selects its original text and map together.
 * @evidence contracts/common.md#clear-and-simple-design One file, descriptor and range index belong to the immutable generation. Dev-server and Metro delivery use the same lookup and eviction owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unavailable scratch storage keeps the original in-memory result. A broken range cannot be returned as a successful empty module.
 * @evidence contracts/common.md#meaningful-documentation The comments identify the proof retained, admission, the serialized payload and its ownership.
 * @evidence contracts/portability.md#os-neutral-implementation The qualified installation cache is preferred, with the existing project-safe scratch creator as fallback. Exclusive creation and a held descriptor bind reads to the same file, whether the filesystem allows immediate unlink or needs a live name.
 * @evidence contracts/performance.md#efficient-algorithms Admission sums string lengths and map fields. Spill writes one module at a time, indexed by producer key. One delivery reads and parses only that module's code and map.
 * @evidence contracts/performance.md#reuse-equivalent-work The cached generation keeps its existing proof and output keys. No recompilation or whole-project deserialization is required to deliver a spilled module.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One open descriptor and one range per output survive per spilled generation. An unlinked file is reclaimed when its descriptor closes, including on abrupt process death. Named scratch receives unlink on eviction and normal worker exit. Failed removal or abrupt exit can leave named files. The producer's initial envelope still exists in memory and no module-size cap is imposed.
 */
export namespace TransformOutputSpill {
  const threshold = 8 * 1024 * 1024;
  const writeFile = promisify(fs.writeFile);
  const live = new Set<Spill>();
  const generations = new WeakMap<ITtscCompilerTransformation, Spill>();

  interface Spill {
    descriptor: number;
    directory?: string;
    file?: string;
    entries: Map<string, { offset: number; size: number }>;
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
  ): Promise<void> {
    const { result } = cached;
    if (
      result.type !== "success" ||
      cached.projectSnapshotComplete !== true ||
      cached.freshDeliveryOnly === true ||
      cached.snapshotDeliveryOnly === true ||
      generations.has(result)
    )
      return;

    const keys = Object.keys(result.typescript);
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
        descriptor: fs.openSync(file, "wx+"),
        directory,
        file,
        entries: new Map(),
      };
    } catch {
      if (directory !== undefined) remove(directory);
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
        await writeFile(spill.descriptor, payload, "utf8");
        if (!ownsGeneration()) {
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

    if (!exitHookRegistered) {
      process.once("exit", () => {
        for (const entry of live) retire(entry);
      });
      exitHookRegistered = true;
    }
    live.add(spill);
    generations.set(result, spill);
    finalized.register(result, spill, spill);
    // Keep the envelope readable through the public cache. Internal delivery
    // uses the shared reader directly to avoid a second read for the map.
    for (const key of keys) {
      Object.defineProperty(result.typescript, key, {
        configurable: true,
        enumerable: true,
        get: () => read(result, key)!.code,
      });
      if (
        result.sourceMaps !== undefined &&
        Object.hasOwn(result.sourceMaps, key)
      )
        Object.defineProperty(result.sourceMaps, key, {
          configurable: true,
          enumerable: true,
          get: () => read(result, key)!.map,
        });
    }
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
    const spill = generations.get(result);
    if (spill === undefined) return undefined;
    const entry = spill.entries.get(key);
    if (entry === undefined)
      throw new Error("ttsc: missing spilled module " + key);
    const bytes = Buffer.allocUnsafe(entry.size);
    let written = 0;
    while (written < bytes.length) {
      const count = fs.readSync(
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
   * Retire the file even if another reference keeps the envelope alive.
   *
   * @evidence contracts/common.md#principled-implementation The generation stops serving before close and removal are attempted.
   * @evidence contracts/common.md#clear-and-simple-design Explicit, finalizer and worker exit cleanup all retire the same live entry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Closed storage cannot replay an empty answer.
   * @evidence contracts/common.md#meaningful-documentation The comment states ownership independently of reachability.
   * @evidence contracts/portability.md#os-neutral-implementation Closing releases the native descriptor and removes any named fallback file.
   * @evidence contracts/performance.md#efficient-algorithms Detaches one live entry and clears its range index without reading the file.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated release performs no second native close.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The finalizer is canceled and the descriptor closed once. Failed native removal keeps no pending job.
   */
  export function release(result: ITtscCompilerTransformation): void {
    const spill = generations.get(result);
    if (spill !== undefined) retire(spill);
  }

  let exitHookRegistered = false;
  const finalized = new FinalizationRegistry<Spill>(retire);

  function retire(spill: Spill): void {
    if (!live.delete(spill)) return;
    finalized.unregister(spill);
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
        return fs.mkdtempSync(path.join(installation, "ttsc-transform-"));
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
      fs.unlinkSync(spill.file!);
      delete spill.file;
      fs.rmdirSync(spill.directory!);
      delete spill.directory;
    } catch {
      // A named file still provides disk storage on filesystems that refuse.
    }
  }

  function close(spill: Spill): void {
    spill.entries.clear();
    try {
      fs.closeSync(spill.descriptor);
    } catch {
      // Attempt removal even if the native close failed.
    }
    if (spill.directory !== undefined) remove(spill.directory, spill.file);
  }

  function remove(directory: string, file?: string): void {
    try {
      if (file !== undefined) fs.unlinkSync(file);
      fs.rmdirSync(directory);
    } catch {
      // The disk cache is optional. A failed removal must not change a verdict.
    }
  }
}
