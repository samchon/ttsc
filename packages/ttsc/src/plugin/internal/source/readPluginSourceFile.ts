import fs from "node:fs";

/**
 * Read one file selected below a plugin source root (#3193).
 *
 * A root can be a link. Its final file entry must be a regular file.
 * Without a no-follow open, compare the descriptor to the current entry
 * before reading. Neither check pins ancestor paths.
 *
 * @param file An entry already listed as a regular file.
 * @param open The native descriptor opener.
 * @returns Bytes and mode from one descriptor, or undefined for a departed
 *   or nonregular entry.
 * @throws When a regular file cannot be opened or read.
 * @evidence contracts/common.md#principled-implementation The opened descriptor supplies the content and mode together. The caller decides whether a lost file invalidates a digest or is omitted from a copy.
 * @evidence contracts/common.md#clear-and-simple-design One operation serves direct hashing and copying without a second content read.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No path reopen supplies bytes after a refused descriptor.
 * @evidence contracts/common.md#meaningful-documentation Documents final entry checks and the limit on ancestor identity.
 * @evidence contracts/portability.md#os-neutral-implementation Native nonblocking and no-follow flags protect POSIX opens. A fallback compares bigint device and inode with the current non-link entry.
 * @evidence contracts/performance.md#efficient-algorithms A successful read opens once and processes the file bytes once. An unsupported no-follow flag or an open failure requires one entry observation.
 * @evidence contracts/performance.md#reuse-equivalent-work The copy uses the descriptor's mode instead of a separate preliminary path stat.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor closes on every exit and only the caller keeps the bytes.
 */
export function readPluginSourceFile(
  file: string,
  open: (name: string, flags: number) => number = fs.openSync,
): { bytes: Buffer; mode: number } | undefined {
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  let descriptor: number;
  try {
    descriptor = open(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | noFollow,
    );
  } catch (error) {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile())
      return undefined;
    throw error;
  }
  try {
    const stats = noFollow
      ? fs.fstatSync(descriptor)
      : fs.fstatSync(descriptor, { bigint: true });
    if (!stats.isFile()) return undefined;
    if (!noFollow) {
      const entry = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (
        !entry?.isFile() ||
        entry.dev !== stats.dev ||
        entry.ino !== stats.ino
      )
        return undefined;
    }
    return { bytes: fs.readFileSync(descriptor), mode: Number(stats.mode) };
  } finally {
    fs.closeSync(descriptor);
  }
}
