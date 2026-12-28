package pathidentity

// Physical returns the path of the existing file or folder that path names,
// without links. Windows gives the spelling of the disk, by finalpath.Of. The
// other systems repeat the letter case that they were asked with.
//
// @evidence contracts/common.md#principled-implementation The system follows every link of the path to an existing object and answers for that object.
// @evidence contracts/common.md#clear-and-simple-design One name lets shared code ask on every system.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path that cannot be followed is an error and never its own spelling.
// @evidence contracts/common.md#meaningful-documentation The comment states the letter case, in which the systems differ.
// @evidence contracts/portability.md#os-neutral-implementation Each system has its own resolver under one signature. That of Windows also resolves junctions and short names, which filepath.EvalSymlinks can leave.
// @evidence contracts/performance.md#efficient-algorithms A local path costs one open on Windows and one walk over its names elsewhere.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A link can move, so each call observes the current state.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The resolvers close their handles, and nothing is retained.
func Physical(path string) (string, error) {
  return physicalPath(path)
}

// Plain returns path in the one spelling with which every key and every
// resolution begins.
//
// On Windows it has the separators of the system and lacks the prefix of an
// extended path, `\\?\C:\...` or `\\?\UNC\server\share`, which names the same
// file. A path of another kind keeps its prefix. Elsewhere a path has no second
// spelling, and it is returned as it is.
//
// @evidence contracts/common.md#principled-implementation Only the two prefixes that Windows documents as another spelling of a drive and of a share are removed. A backslash is a character of a name elsewhere.
// @evidence contracts/common.md#clear-and-simple-design Shared code begins with one call on every system.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A device path and an unknown prefix are not guessed at.
// @evidence contracts/common.md#meaningful-documentation The comment shows both prefixes, the fate of others and the answer elsewhere.
// @evidence contracts/portability.md#os-neutral-implementation Each system owns its spellings, and no prefix of another system is interpreted.
// @evidence contracts/performance.md#efficient-algorithms At most one scan of the text and no file system query.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The conversion costs less than a lookup of its answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Plain(path string) string {
  return plainPath(path)
}
