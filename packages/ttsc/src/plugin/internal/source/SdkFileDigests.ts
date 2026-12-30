import { PluginCacheRecord } from "../PluginCacheRecord";
import { PluginContentIdentities } from "./PluginContentIdentities";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import { pluginSourceCovers } from "./pluginSourceCovers";
import { recordCacheFileUse } from "./recordCacheFileUse";

/**
 * The content digests of the settled files of an SDK, one by one, for the time
 * in which another file of it is not settled (samchon/ttsc#4053).
 *
 * The digest of a whole SDK is recorded only when each of its files is older
 * than a clock reference. One file in the newest tick withholds it, and without
 * these rows every reading would then read all the others again.
 *
 * WARNING (samchon/ttsc#3337): a file that was not settled when it was read has
 * no row. It could have been written again in the tick it shows, so its content
 * is read again even when it looks settled later.
 *
 * @evidence contracts/common.md#principled-implementation A row pairs the digest of one file with the metadata it had before and after the read, both older than the clock reference of its device. A later write moves the change time and so withdraws the row.
 * @evidence contracts/common.md#clear-and-simple-design This owner keeps the shape of the record. The SDK reader decides which files are settled and when the rows are proven.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A file without a row is read. No row stands for a file whose stamps were open.
 * @evidence contracts/common.md#meaningful-documentation The prose states when the rows are needed and which files never get one.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The reader supplies the names and the native metadata as text.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Members state their work.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Members state the condition of the reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One record per SDK and release lies in the collected identity folder. Nothing stays in memory.
 */
export namespace SdkFileDigests {
  /**
   * The metadata and the content digest of each settled file, by its name
   * within the SDK.
   *
   * @evidence contracts/common.md#principled-implementation The metadata names the state whose bytes the digest describes.
   * @evidence contracts/common.md#clear-and-simple-design A pair by name is all that a reading compares.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A file that was not settled is left out instead of being marked.
   * @evidence contracts/common.md#meaningful-documentation The sentence names both members and the key.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type carries text without interpreting it.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type holds no resource.
   */
  export type Rows = ReadonlyMap<
    string,
    readonly [signature: string, digest: string]
  >;

  /**
   * The recorded rows of an SDK, or none for a missing, damaged or foreign
   * record.
   *
   * @param store The opened store.
   * @param root Folder of the SDK.
   * @returns The rows. The caller compares the metadata of each file.
   * @evidence contracts/common.md#principled-implementation Format, release, SDK and every row are checked before one is returned.
   * @evidence contracts/common.md#clear-and-simple-design The record codec checks for damage, and this member checks the shape.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A record that does not qualify gives no rows, so the content is read.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a missing record means and what is left to the caller.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The identity store owns the location.
   * @evidence contracts/performance.md#efficient-algorithms One file is read and parsed, with one pass over its rows.
   * @evidence contracts/performance.md#reuse-equivalent-work Every process with the same release and cache root shares the rows.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The rows live as long as the reading that asked for them. The use is noted for the collector.
   */
  export function read(
    store: PluginContentIdentities.Store,
    root: string,
  ): Rows {
    const file = PluginContentIdentities.recordLocation(store, KIND, root);
    const record = PluginCacheRecord.read(file) as Partial<IRecord> | undefined;
    if (
      record?.format !== FORMAT ||
      record.version !== store.version ||
      record.root !== root ||
      !Array.isArray(record.rows) ||
      !record.rows.every(
        (row) =>
          Array.isArray(row) &&
          row.length === 3 &&
          row.every((value) => typeof value === "string"),
      )
    )
      return new Map();
    recordCacheFileUse(file);
    return new Map(
      record.rows.map(([name, signature, digest]) => [
        name,
        [signature, digest],
      ]),
    );
  }

  /**
   * Replace the rows of an SDK. A failed write costs only another reading.
   *
   * @param store The opened store. Nothing is written when its root lies in the
   *   SDK, since the record would change what it describes.
   * @param root Folder of the SDK.
   * @param rows Every settled file, with metadata that was the same before and
   *   after its content was read.
   * @evidence contracts/common.md#principled-implementation The rows replace the former ones, so a file that left or is not settled any more keeps none.
   * @evidence contracts/common.md#clear-and-simple-design The cache layout owns the atomic replacement and the record codec the framing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The parameters state the proof that the caller must bring. A failure is not hidden behind an older record of another state, because each row names its own state.
   * @evidence contracts/common.md#meaningful-documentation The prose states the effect of a failure and the refused place.
   * @evidence contracts/portability.md#os-neutral-implementation Containment and replacement use the native path rules of their owners.
   * @evidence contracts/performance.md#efficient-algorithms One serialization and one write in the number of files.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller writes only when it has read a settled file.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One file per SDK is replaced and ages out with the other records.
   */
  export function write(
    store: PluginContentIdentities.Store,
    root: string,
    rows: Rows,
  ): void {
    if (pluginSourceCovers(root, store.root, "directory")) return;
    const file = PluginContentIdentities.recordLocation(store, KIND, root);
    try {
      SourceBuildCacheLayout.prepareRecordDirectory(file);
      SourceBuildCacheLayout.replaceCacheMetadataFile(
        file,
        PluginCacheRecord.encode(file, {
          format: FORMAT,
          version: store.version,
          root,
          rows: Array.from(rows, ([name, [signature, digest]]) => [
            name,
            signature,
            digest,
          ]),
        } satisfies IRecord),
      );
    } catch {
      // A record is an optimization; the digests just read stand.
    }
  }

  /** Record family in the identity store. */
  const KIND = "goroot-files";

  /** Move it whenever the shape of the record or the meaning of a row changes. */
  const FORMAT = "ttsc-goroot-files-v1";

  interface IRecord {
    format: string;
    version: string;
    root: string;
    rows: [name: string, signature: string, digest: string][];
  }
}
