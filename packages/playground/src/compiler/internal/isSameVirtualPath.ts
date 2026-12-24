/**
 * Whether two absolute virtual paths name the same file.
 *
 * A configured work directory or entry may carry a trailing slash, a doubled
 * slash or a `./` prefix, while the compiler reports the resolved path. Only
 * these spellings are equal; case and `..` segments stay significant.
 *
 * @evidence contracts/common.md#principled-implementation Empty and `.` segments name no directory, so dropping them compares the location instead of its spelling.
 * @evidence contracts/common.md#clear-and-simple-design One predicate answers for the compile and lint lanes, which compare a reported path with the same entry.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The whole path must match; a shared file name or suffix is not taken as identity.
 * @evidence contracts/common.md#meaningful-documentation The comment names where each spelling comes from and which differences stay significant.
 */
export function isSameVirtualPath(left: string, right: string): boolean {
  return left === right || segmentsOf(left) === segmentsOf(right);
}

/** Path segments without the ones that name no directory. */
function segmentsOf(path: string): string {
  return path
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
}
