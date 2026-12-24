import type { UnitWorkerPool } from "./UnitWorkerPool";

/**
 * Send one report to the pool as a JSON line.
 *
 * Every thread of a worker writes to the same pipe. A blocking pipe takes a
 * line of this size in one write, so the lines of two threads do not mix.
 *
 * @param write Writes the start of the bytes and returns how many.
 * @evidence contracts/common.md#principled-implementation JSON escapes a line feed inside a text, so each report is exactly one line.
 * @evidence contracts/common.md#clear-and-simple-design The framing of a report lives here alone; the worker loop and the guard of each thread supply their own write.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed write throws, and a partial one continues with the rest.
 * @evidence contracts/common.md#meaningful-documentation States the form of a report and why threads may share the pipe.
 * @evidence contracts/portability.md#os-neutral-implementation The text is UTF-8 on every system.
 * @evidence contracts/performance.md#efficient-algorithms Work is linear in the length of the report.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every report is sent once; nothing is shared.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept; the pipe belongs to the caller.
 */
export function writeUnitReport(
  write: (bytes: Buffer) => number,
  report: UnitWorkerPool.Report,
): void {
  let bytes: Buffer = Buffer.from(JSON.stringify(report) + "\n");
  while (bytes.length) bytes = bytes.subarray(write(bytes));
}
