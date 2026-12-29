import { normalizeVirtualPath } from "@ttsc/wasm";

/**
 * Whether two absolute virtual paths name the same file.
 *
 * A configured work directory or entry can be spelled with a trailing slash, a
 * `..` segment or a backslash, while the compiler reports the path under which
 * the virtual filesystem holds the file. That filesystem decides which
 * spellings are equal; case stays significant.
 *
 * @evidence contracts/common.md#principled-implementation Both paths take the form of the filesystem that stores the file, so the comparison agrees with what the compiler could open.
 * @evidence contracts/common.md#clear-and-simple-design One predicate answers for the compile and lint lanes, which compare a reported path with the same entry.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The whole path must match; a shared file name or suffix is not taken as identity.
 * @evidence contracts/common.md#meaningful-documentation The comment names where each spelling comes from and which difference stays significant.
 */
export function isSameVirtualPath(left: string, right: string): boolean {
  return (
    left === right || normalizeVirtualPath(left) === normalizeVirtualPath(right)
  );
}
