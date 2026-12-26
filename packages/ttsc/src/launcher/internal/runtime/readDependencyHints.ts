import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import path from "node:path";

/**
 * Read the final served-project list or the new requests of a live run.
 * Requests are append-only. Pass the same cursor starting at offset zero for
 * every notification of one run's request file (#3245).
 *
 * @param descriptor An open hint file. The caller retains ownership.
 * @param cursor With a cursor, skip malformed requests and leave an incomplete
 *   final line for the next notification. Without it, reject either fault.
 * @evidence contracts/common.md#principled-implementation A line feed ends each UTF-8 frame. Absolute paths cannot begin with the quote introducing a JSON string. An incomplete frame cannot select a project.
 * @evidence contracts/common.md#clear-and-simple-design The presence of the caller's cursor distinguishes incremental request delivery from final list publication.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An invalid or truncated final list cannot replace an earlier record. Invalid requests leave later frames readable.
 * @evidence contracts/common.md#meaningful-documentation States the two uses, the append-only constraint and the byte position carried between calls.
 * @evidence contracts/portability.md#os-neutral-implementation Native file identity and absolute paths come from Node. Byte boundaries precede decoding so an incomplete UTF-8 character waits for the next append.
 * @evidence contracts/performance.md#efficient-algorithms Each read scans only bytes beyond the last complete request, or the whole final list once.
 * @evidence contracts/performance.md#reuse-equivalent-work Matching device and inode with sufficient size permit resuming an append-only file. A replacement or truncation resets the scan.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The cursor holds two identifiers and one byte count. The unread bytes and decoded paths scale with the suffix without a separate size limit.
 */
export function readDependencyHints(
  descriptor: number,
  cursor?: { dev?: bigint; ino?: bigint; offset: number },
): string[] {
  const stat = fs.fstatSync(descriptor, { bigint: true });
  if (!stat.isFile()) throw new Error("invalid dependency hint file");
  const { dev, ino } = stat;
  const size = Number(stat.size);
  const offset =
    cursor !== undefined &&
    cursor.dev === dev &&
    cursor.ino === ino &&
    cursor.offset <= size
      ? cursor.offset
      : 0;
  const bytes = Buffer.allocUnsafe(size - offset);
  for (let read = 0; read < bytes.length; ) {
    const count = fs.readSync(
      descriptor,
      bytes,
      read,
      bytes.length - read,
      offset + read,
    );
    if (count === 0) throw new Error("truncated dependency hints");
    read += count;
  }
  const end = bytes.lastIndexOf(10) + 1;
  if (cursor === undefined && end !== bytes.length)
    throw new Error("incomplete dependency hint");
  const projects: string[] = [];
  for (let start = 0; start < end; ) {
    const next = bytes.indexOf(10, start);
    const frame = bytes.subarray(start, next);
    start = next + 1;
    try {
      if (!isUtf8(frame)) throw new Error("invalid dependency hint encoding");
      const line = frame.toString("utf8");
      const name: unknown = line.startsWith('"') ? JSON.parse(line) : line;
      if (
        typeof name !== "string" ||
        !path.isAbsolute(name) ||
        name.includes("\0")
      )
        throw new Error("invalid dependency hint");
      projects.push(name);
    } catch (error) {
      if (cursor === undefined) throw error;
      // A malformed request must not hide later complete requests.
    }
  }
  if (cursor !== undefined) {
    cursor.dev = dev;
    cursor.ino = ino;
    cursor.offset = offset + end;
  }
  return projects;
}
