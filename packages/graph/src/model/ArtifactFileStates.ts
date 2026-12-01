import { createHash } from "node:crypto";
import fs from "node:fs";
import { projectClockReferences } from "ttsc/plugin-source";

/**
 * The content hashes of one publication's input files, kept while each file's
 * metadata stands for its bytes (samchon/ttsc#1976).
 *
 * A session asks whether its published artifacts are stale on every request,
 * and a lint rule can declare a whole documentation tree. Metadata stands for
 * content only when both of its stamps are older than a clock reference minted
 * on the same device: a write inside the reference's own tick could otherwise
 * leave every field equal. The references are minted again for each comparison,
 * so a clock rolled back between two of them cannot make a newer write look
 * older. A device without a reference keeps the content comparison.
 *
 * @evidence contracts/common.md#principled-implementation Identity, size, modification and change time equal those read around the recorded hash, and both stamps precede a fresh reference of the device, so no later write can share them.
 * @evidence contracts/common.md#clear-and-simple-design One object owns the references and the recorded hashes; the fingerprint decides which files it asks for.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Equal metadata alone never stands for content: an unseparable stamp, an unknown device or a file that moved around its read is read again.
 * @evidence contracts/common.md#meaningful-documentation The comment states the cost that set the rule, the separability premise and why references are renewed.
 * @evidence contracts/portability.md#os-neutral-implementation Nanosecond native metadata and the reference of each device decide; no platform branch exists here.
 * @evidence contracts/performance.md#efficient-algorithms An unchanged file costs one stat; a moved or unseparable one adds its bytes and a second stat.
 * @evidence contracts/performance.md#reuse-equivalent-work Hashes are reused across the comparisons of one publication while their metadata holds.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each comparison replaces the rows with those it asked for, so a removed file leaves with the next one; the owning publication releases the object.
 */
export class ArtifactFileStates {
  private references: ReadonlyMap<bigint, bigint> = new Map();
  private previous = new Map<string, { hash: string; signature: string }>();
  private current = new Map<string, { hash: string; signature: string }>();

  /**
   * @param root Directory whose device and installation select the references.
   * @param operations Native operations, replaceable by tests.
   */
  public constructor(
    private readonly root: string,
    private readonly operations: {
      /** Reads one file's bytes. */
      read(file: string): Buffer;

      /** Mints the references of the root's devices. */
      references(root: string): ReadonlyMap<bigint, bigint>;
    } = {
      read: (file) => fs.readFileSync(file),
      references: projectClockReferences,
    },
  ) {}

  /**
   * Start one comparison: mint its references before its first reading, and let
   * only the files it asks for stay recorded.
   *
   * @evidence contracts/common.md#principled-implementation References minted before the first reading precede every write this comparison could race.
   * @evidence contracts/common.md#clear-and-simple-design Rotating one current set replaces per-file expiry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A mint that yields no reference leaves every file to its content.
   * @evidence contracts/common.md#meaningful-documentation The comment states the ordering and what the rotation drops.
   * @evidence contracts/portability.md#os-neutral-implementation The supplied operation mints per native device.
   * @evidence contracts/performance.md#efficient-algorithms One mint and one map rotation, independent of the file count.
   * @evidence contracts/performance.md#reuse-equivalent-work Rows of the last comparison stay available to this one.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Rows the last comparison did not ask for are released here.
   */
  public begin(): void {
    this.references = this.operations.references(this.root);
    this.previous = this.current;
    this.current = new Map();
  }

  /**
   * The content hash of a regular file whose metadata the caller just read.
   *
   * @evidence contracts/common.md#principled-implementation An equal qualified signature returns the recorded hash; any other file is read and recorded only when its metadata held still around the read.
   * @evidence contracts/common.md#clear-and-simple-design One method decides reuse, reading and recording for one file.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A read that fails throws to the fingerprint, which owns absence.
   * @evidence contracts/common.md#meaningful-documentation The comment names the precondition the caller supplies.
   * @evidence contracts/portability.md#os-neutral-implementation Nanosecond native metadata is compared as reported.
   * @evidence contracts/performance.md#efficient-algorithms A reused file costs a map lookup; a read one costs its bytes and one stat.
   * @evidence contracts/performance.md#reuse-equivalent-work The recorded hash serves later comparisons while its signature qualifies.
   * @evidence contracts/performance.md#bound-retention-and-release-resources At most one row per asked file is retained until the next comparison.
   */
  public hash(file: string, stats: fs.BigIntStats): string {
    const signature = this.signature(stats);
    const row = this.previous.get(file);
    if (signature !== undefined && row?.signature === signature) {
      this.current.set(file, row);
      return row.hash;
    }
    const hash = createHash("sha256")
      .update(this.operations.read(file))
      .digest("hex");
    if (
      signature !== undefined &&
      this.signature(fs.statSync(file, { bigint: true })) === signature
    )
      this.current.set(file, { hash, signature });
    return hash;
  }

  /** The metadata signature, when both stamps precede the device's reference. */
  private signature(stats: fs.BigIntStats): string | undefined {
    const reference = this.references.get(stats.dev);
    return reference !== undefined &&
      stats.mtimeNs < reference &&
      stats.ctimeNs < reference
      ? [
          stats.dev,
          stats.ino,
          stats.nlink,
          stats.mode,
          stats.size,
          stats.mtimeNs,
          stats.ctimeNs,
        ].join(":")
      : undefined;
  }
}
