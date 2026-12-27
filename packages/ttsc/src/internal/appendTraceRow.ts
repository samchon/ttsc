import fs from "node:fs";

/**
 * Publish a worker's first trace row at close, then append in place.
 *
 * A failed entry build can stop a worker before its first write (#3502).
 *
 * @param file Absolute JSONL path in the coordinator's scratch directory.
 * @param first Whether this writer has yet to publish a row.
 * @param write Write the complete row or throw. The descriptor is borrowed.
 *
 * @evidence contracts/common.md#principled-implementation A writer becomes visible by rename after its first complete write and close. Later appends require that stream.
 * @evidence contracts/common.md#clear-and-simple-design The writer accounts for bytes. This operation owns the descriptor and first publication.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Open, write, close and rename failures reach the integrity handler. A torn later append remains visible to the reader.
 * @evidence contracts/common.md#meaningful-documentation The parameters specify descriptor ownership and the writer's publication state.
 * @evidence contracts/portability.md#os-neutral-implementation The exclusive staging file shares the writer's directory and closes before rename on every platform.
 * @evidence contracts/performance.md#efficient-algorithms Only the first row requires a rename. Each call writes just the new bytes.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each event requires its own append.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Every descriptor closes in finally. The coordinator reclaims scratch left by a stopped worker or a failed unlink.
 */
export function appendTraceRow(
  file: string,
  first: boolean,
  write: (fd: number) => void,
): void {
  const target = first ? file + ".pending" : file;
  const fd = fs.openSync(
    target,
    first ? "wx" : fs.constants.O_WRONLY | fs.constants.O_APPEND,
    0o600,
  );
  try {
    try {
      write(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (first) fs.renameSync(target, file);
  } catch (error) {
    if (first)
      try {
        fs.unlinkSync(target);
      } catch {
        // Keep the publication error. Scratch cleanup owns any remainder.
      }
    throw error;
  }
}
