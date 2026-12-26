import fs from "node:fs";
import path from "node:path";

/**
 * Track one attempt to populate a private emit directory (#3265). Its owner
 * keeps the root and any earlier contents. Callers append only files they
 * exclusively created and keep the tree private until the attempt ends.
 *
 * @evidence contracts/common.md#principled-implementation Only successful single-directory creates enter the rollback list. A partially created path can therefore be undone even when its last component fails.
 * @evidence contracts/common.md#clear-and-simple-design One attempt owns directory preparation and rollback for bundles, extracted outputs and parked seeds.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Existing occupants never count as creations. No recursive removal occurs.
 * @evidence contracts/common.md#meaningful-documentation The class describes the private root, exclusive writes and the lifetime of the ownership records.
 * @evidence contracts/portability.md#os-neutral-implementation Native path operations select parents. Native mkdir and lstat distinguish existing directories from files and links.
 * @evidence contracts/performance.md#efficient-algorithms Each distinct directory takes one creation attempt. Path work includes the lengths of the visited prefixes.
 * @evidence contracts/performance.md#reuse-equivalent-work Prepared parents serve all later siblings in this attempt.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller releases the lists of file and directory paths when delivery succeeds or rolls back. No file contents or descriptors are held.
 */
export class RuntimeOutputDelivery {
  private readonly ready = new Set<string>();
  private readonly created: string[] = [];
  private start: number | undefined;

  /** Keep any files listed by an earlier attempt. */
  public constructor(
    private readonly root: string,
    public readonly files: string[] = [],
  ) {
    this.start = files.length;
  }

  /**
   * Prepare a directory selected by a validated output path under the root.
   *
   * @evidence contracts/common.md#principled-implementation Walking back to the first prepared ancestor makes the forward walk create parents before children.
   * @evidence contracts/common.md#clear-and-simple-design The caller selects paths and owns the root. This operation records which descendants it created.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A file or link occupying a directory name stops delivery.
   * @evidence contracts/common.md#meaningful-documentation The caller supplies a validated descendant or the root itself.
   * @evidence contracts/portability.md#os-neutral-implementation Native dirname and mkdir handle separators and filesystem aliases.
   * @evidence contracts/performance.md#efficient-algorithms One visit per unprepared ancestor and one set lookup at a prepared parent, including path text costs.
   * @evidence contracts/performance.md#reuse-equivalent-work Already prepared directories require no native calls.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The temporary stack holds at most the directory depth in paths.
   */
  public prepare(directory: string): void {
    if (this.start === undefined) throw new Error("delivery already withdrawn");
    if (this.ready.has(directory)) return;
    if (this.ready.size === 0) {
      fs.mkdirSync(this.root, { recursive: true });
      this.ready.add(path.resolve(this.root));
    }
    const pending: string[] = [];
    let next = path.resolve(directory);
    while (!this.ready.has(next)) {
      pending.push(next);
      const parent = path.dirname(next);
      if (parent === next) throw new Error("output outside delivery root");
      next = parent;
    }
    while (pending.length) {
      const parent = pending.pop()!;
      try {
        fs.mkdirSync(parent);
        this.created.push(parent);
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== "EEXIST" ||
          !fs.lstatSync(parent).isDirectory()
        )
          throw error;
      }
      this.ready.add(parent);
    }
  }

  /**
   * Create an output in a prepared directory and record it before writing.
   * The caller rolls back the attempt on any error, including a failed close.
   *
   * @evidence contracts/common.md#principled-implementation Exclusive creation precedes registration, which precedes the first write. Partial files belong to this attempt.
   * @evidence contracts/common.md#clear-and-simple-design Extracted outputs and standalone check state use the same creation order.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No existence check or truncating open can replace an existing file.
   * @evidence contracts/common.md#meaningful-documentation The caller owns the directory and failure cleanup.
   * @evidence contracts/portability.md#os-neutral-implementation Native exclusive open refuses an occupied path, including a link, without following it for writing.
   * @evidence contracts/performance.md#efficient-algorithms One open, one write of the supplied bytes or UTF-8 text and one close.
   * @evidence contracts/performance.md#reuse-equivalent-work The same descriptor establishes ownership and receives the bytes.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor closes in finally. Only the path is retained for rollback.
   */
  public write(target: string, data: string | Buffer): void {
    if (this.start === undefined) throw new Error("delivery already withdrawn");
    const output = fs.openSync(target, "wx");
    try {
      this.files.push(target);
      fs.writeFileSync(output, data);
    } finally {
      fs.closeSync(output);
    }
  }

  /**
   * Withdraw files before their directories. Leave occupied directories alone.
   *
   * @evidence contracts/common.md#principled-implementation Reverse creation order removes each child before its parent. An earlier occupant is never listed.
   * @evidence contracts/common.md#clear-and-simple-design One cleanup handles every failure after placement begins.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only owned files and empty owned directories are removed.
   * @evidence contracts/common.md#meaningful-documentation Cleanup is best effort and preserves the delivery failure.
   * @evidence contracts/portability.md#os-neutral-implementation Native unlink and nonrecursive rmdir preserve occupied directories.
   * @evidence contracts/performance.md#efficient-algorithms Each owned path has one removal attempt.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Rollback produces no reusable result.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Removal failures leave the remaining paths for run cleanup.
   */
  public rollback(): void {
    const start = this.start;
    if (start === undefined) return;
    this.start = undefined;
    this.ready.clear();
    while (this.files.length > start)
      try {
        fs.unlinkSync(this.files.pop()!);
      } catch {
        /* The run owner can retry cleanup. */
      }
    while (this.created.length)
      try {
        fs.rmdirSync(this.created.pop()!);
      } catch {
        /* Never remove another occupant. */
      }
  }
}
