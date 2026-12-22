/**
 * An immutable sorted list whose successor is written out when it is read.
 *
 * Every row of a project is in one list, and an edit replaces a few of them.
 * Writing the list out for each edit costs the project (samchon/ttsc#2694),
 * while many questions never read it. So a successor holds the list it came
 * from and the rows that moved since, and merges them on the first read.
 *
 * @evidence contracts/common.md#principled-implementation A written list and the later differences determine the current rows, and the comparison determines their places.
 * @evidence contracts/common.md#clear-and-simple-design Succession and reading are the two operations; whether a list is written out is known to this class alone.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A reader gets one complete frozen array, never a view that later edits could move.
 * @evidence contracts/common.md#meaningful-documentation Native prose states what is deferred and why.
 * @evidenceExclude contracts/performance.md#efficient-algorithms advance and all own the work; the declaration groups their state.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work all keeps the written list.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources advance bounds the differences a list may hold.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation holds arrays in memory.
 */
export class TtscGraphRows<T extends object> {
  private constructor(
    private written: readonly T[],
    private pending: Step<T> | undefined,
    private readonly compare: (left: T, right: T) => number,
    /** How many rows the list has. */
    readonly size: number,
  ) {}

  /**
   * A list of rows that are already in order and that nobody changes.
   *
   * @evidence contracts/common.md#principled-implementation The order is the caller's to prove; every successor keeps it by the same comparison.
   * @evidence contracts/common.md#clear-and-simple-design One factory starts a list; every other one comes from advance.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Both premises are stated instead of being repaired by another sort.
   * @evidence contracts/common.md#meaningful-documentation The headline states both premises.
   * @evidence contracts/performance.md#efficient-algorithms The array is adopted without a pass over it.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The first list has no predecessor.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The list holds the array its caller gave.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation holds an array in memory.
   */
  static of<T extends object>(
    rows: readonly T[],
    compare: (left: T, right: T) => number,
  ): TtscGraphRows<T> {
    return new TtscGraphRows(rows, undefined, compare, rows.length);
  }

  /**
   * Every row in order. A second read returns the same array.
   *
   * @evidence contracts/common.md#principled-implementation Rows that keep their place are copied in it, and each new row is placed after those it does not precede.
   * @evidence contracts/common.md#clear-and-simple-design Reading is the only place that merges.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A row that left and came back is counted once, by its identity.
   * @evidence contracts/common.md#meaningful-documentation The headline states the identity of repeated answers.
   * @evidence contracts/performance.md#efficient-algorithms Only the new rows are compared, by their own sort and one binary search each; the others are copied once, however many edits preceded the read.
   * @evidence contracts/performance.md#reuse-equivalent-work The written array serves every later read of this list and is what its successors start from.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Writing the list out releases its differences and the array they applied to.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation merges arrays in memory.
   */
  get all(): readonly T[] {
    if (this.pending !== undefined) {
      this.written = merge(this.written, this.pending, this.compare);
      this.pending = undefined;
    }
    return this.written;
  }

  /**
   * The successor without the removed rows and with the added ones.
   *
   * Every removed row must be in this list. This list keeps its rows, and the
   * caller must not change either argument any more.
   *
   * @evidence contracts/common.md#principled-implementation The difference is recorded over the rows of this list, so applying all recorded ones in turn gives the successor's.
   * @evidence contracts/common.md#clear-and-simple-design The step is stored; merging it is the reader's.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent removed row is a broken premise of the caller and is not searched for.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the premise and who owns the arguments.
   * @evidence contracts/performance.md#efficient-algorithms An edit costs one step, and the first rows of an empty list one sort. The list is written out at once when its differences reach a quarter of it, which spreads that pass over the edits that made it necessary.
   * @evidence contracts/performance.md#reuse-equivalent-work Without a difference the list is its own successor; otherwise both share the written array and the earlier steps.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Rows no longer in the list are held at most until the differences reach a quarter of it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation records a difference in memory.
   */
  advance(removed: readonly T[], added: readonly T[]): TtscGraphRows<T> {
    if (removed.length === 0 && added.length === 0) return this;
    // The rows of a first generation are only sorted, not placed among others.
    if (this.size === 0)
      return TtscGraphRows.of(
        Object.freeze([...added].sort(this.compare)),
        this.compare,
      );
    const step: Step<T> = {
      earlier: this.pending,
      removed,
      added,
      weight: (this.pending?.weight ?? 0) + removed.length + added.length,
    };
    const next = new TtscGraphRows(
      this.written,
      step,
      this.compare,
      this.size - removed.length + added.length,
    );
    if (step.weight * 4 >= next.size) void next.all;
    return next;
  }
}

/** One edit of a list, over the edits before it. */
interface Step<T> {
  readonly earlier: Step<T> | undefined;
  readonly removed: readonly T[];
  readonly added: readonly T[];

  /** How many rows this edit and the ones before it moved. */
  readonly weight: number;
}

/** Apply every step to the sorted rows in one pass over them. */
function merge<T extends object>(
  rows: readonly T[],
  last: Step<T>,
  compare: (left: T, right: T) => number,
): readonly T[] {
  // From the newest step back, the first mention of a row decides about it. One
  // that left and came back leaves its old place too.
  const settled = new Set<T>();
  const dropped = new Set<T>();
  const batches: T[][] = [];
  for (
    let step: Step<T> | undefined = last;
    step !== undefined;
    step = step.earlier
  ) {
    const batch: T[] = [];
    for (const row of step.added)
      if (!settled.has(row)) {
        settled.add(row);
        batch.push(row);
      }
    batches.push(batch);
    for (const row of step.removed) {
      settled.add(row);
      dropped.add(row);
    }
  }
  const added = batches.reverse().flat().sort(compare);
  const output: T[] = [];
  let index = 0;
  const copyUntil = (end: number): void => {
    for (; index < end; index++) {
      const row = rows[index]!;
      if (!dropped.has(row)) output.push(row);
    }
  };
  for (const row of added) {
    let low = index;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (compare(rows[middle]!, row) <= 0) low = middle + 1;
      else high = middle;
    }
    copyUntil(low);
    output.push(row);
  }
  copyUntil(rows.length);
  return Object.freeze(output);
}
