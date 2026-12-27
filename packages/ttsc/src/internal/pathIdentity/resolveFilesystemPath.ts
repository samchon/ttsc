import path from "node:path";

/**
 * Normalize a path lexically, without touching the filesystem.
 *
 * On Windows, forward slashes become backslashes and the extended-length
 * prefixes a native API can return (`\\?\C:\...` and `\\?\UNC\server\share`)
 * are removed, so one location spelled by Node, by `fs.realpathSync.native`,
 * and by a user compares equal before any identity is taken. POSIX paths are
 * only resolved. Relative spellings also depend on the selected path API's
 * current-directory resolution; `platform` chooses path syntax, not an
 * independent filesystem.
 *
 * Nearly every path a watch asks about is in its normal form already, and Node
 * writes such a path anew, one segment after the other. It is returned as it is
 * instead, so whoever keeps the result keeps no second text
 * (samchon/ttsc#2895).
 *
 * @param platform Path semantics; defaults to the host platform.
 * @param native Node's own resolution, which writes a new text for its answer.
 * @evidence contracts/common.md#principled-implementation Native path resolution removes only recognized drive and UNC extended-length aliases; it normalizes lexical spelling without pretending to establish filesystem identity.
 * @evidence contracts/common.md#clear-and-simple-design One Windows normalization branch precedes the selected path API, keeping lexical syntax separate from physical realpath and case-policy decisions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Recognized Windows path prefixes are native syntax, not consumer exceptions; no filesystem method or global state is replaced.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains lexical scope, supported extended prefixes and the platform argument, separately from the acknowledgments.
 * @evidence contracts/portability.md#os-neutral-implementation Explicit win32 or posix path semantics handle native separators and Windows extended drive/UNC representations without assuming casing establishes physical identity.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Local and returned strings scale with supplied and resolved path text, but this lexical operation owns no independent historical population, handle or running task.
 * @evidence contracts/performance.md#efficient-algorithms Windows separator replacement traverses path text, and only a path with an extended prefix is inspected further; selected path.resolve performs lexical segment/current-directory resolution, and only for a path that is not in its normal form. A fixed expression count is not constant work, and no native filesystem identity query or directory enumeration occurs here.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This lexical normalizer coordinates no work across requests and retains no cache; relative results depend on current-directory resolution as well as the explicit arguments.
 */
export function resolveFilesystemPath(
  location: string,
  platform: NodeJS.Platform = process.platform,
  native: Record<"posix" | "win32", Pick<path.PlatformPath, "resolve">> = path,
): string {
  if (platform !== "win32")
    return location.startsWith("/") && !UNRESOLVED_POSIX.test(location)
      ? location
      : native.posix.resolve(location);
  const normalized = location.replaceAll("/", "\\");
  if (DRIVE_PATH.test(normalized) && !UNRESOLVED_WIN32.test(normalized))
    return normalized;
  if (normalized.startsWith("\\\\?\\")) {
    const rest = normalized.slice(4);
    if (/^unc\\/i.test(rest))
      return native.win32.resolve(`\\\\${rest.slice(4)}`);
    if (/^[A-Za-z]:\\/.test(rest)) return native.win32.resolve(rest);
  }
  return native.win32.resolve(normalized);
}

/** An empty, `.` or `..` segment, or a separator at the end. */
const UNRESOLVED_POSIX = /\/\.{0,2}(?:\/|$)/;

const UNRESOLVED_WIN32 = /\\\.{0,2}(?:\\|$)/;

/** A path from the root of a drive, without a stream or a device name. */
const DRIVE_PATH = /^[A-Za-z]:\\[^:]*$/;
