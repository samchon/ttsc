import fs from "node:fs";

/**
 * Append one row to a writer's private trace stream.
 *
 * @param file Absolute JSONL path in the coordinator's scratch directory.
 * @param _first Whether this writer has yet to publish a row.
 * @param write Write the complete row or throw. The descriptor is borrowed.
 *
 * @evidence contracts/common.md#principled-implementation Each call appends the writer's own bytes and closes the descriptor before returning.
 * @evidence contracts/common.md#clear-and-simple-design The writer accounts for bytes. This operation owns the open and close.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Open, write and close failures reach the writer's integrity handler.
 * @evidence contracts/common.md#meaningful-documentation The parameters specify descriptor ownership and the writer's publication state.
 * @evidence contracts/portability.md#os-neutral-implementation Node opens the native path supplied by the writer.
 * @evidence contracts/performance.md#efficient-algorithms Appending only visits the new row.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each event requires its own append.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor closes on success or failure. The coordinator owns the stream.
 */
export function appendTraceRow(
  file: string,
  _first: boolean,
  write: (fd: number) => void,
): void {
  const fd = fs.openSync(file, "a", 0o600);
  try {
    write(fd);
  } finally {
    fs.closeSync(fd);
  }
}
