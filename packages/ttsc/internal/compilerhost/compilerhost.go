// Package compilerhost holds the one place where every compiler host of this
// module can be seen before a Program reads through it.
//
// WARNING: it imports nothing. Every plugin build compiles it, and a package
// that imports the compiler waits for all of it, reads its types and holds up
// the driver above, however small it is.
package compilerhost

// wrapped makes the host that a Program uses. The product leaves it nil.
var wrapped func(directory string, host any) any

// WrapEvery registers what makes the host of every Program in this process,
// below every parse cache and count of the product. wrap gets the working
// directory of the Program and the host the driver made, and returns the one to
// use. Both hosts are the compiler's CompilerHost.
//
// Call it from an init function. The module's tests do so in
// internal/libraryfixture, because hundreds of small projects in one process
// would otherwise parse the default libraries hundreds of times.
//
// @evidence contracts/common.md#principled-implementation One registration at the start of a process, as plugins register, so no Program sees two different ways to make its host.
// @evidence contracts/common.md#clear-and-simple-design One variable behind two functions. The hosts have no type here, because naming it would import the compiler.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The driver itself passes each host through Wrapped; no function of the compiler is replaced.
// @evidence contracts/common.md#meaningful-documentation Native prose states what wrap receives, when to register it and why the tests do.
// @evidenceExclude contracts/portability.md#os-neutral-implementation An assignment performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The registered function owns any reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources One function lives as long as the process.
func WrapEvery(wrap func(directory string, host any) any) { wrapped = wrap }

// Wrapped returns the host for a Program whose working directory is directory.
// Without a registration that is host itself.
//
// @evidence contracts/common.md#principled-implementation Every host of the driver passes here once, before the parse caches and counts above it.
// @evidence contracts/common.md#clear-and-simple-design One nil check and one call.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A process without a registration uses the very host the driver made.
// @evidence contracts/common.md#meaningful-documentation Native prose names the result without a registration.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The directory is handed on unread.
// @evidence contracts/performance.md#efficient-algorithms Constant work for each Program.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The registered function owns any reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Wrapped(directory string, host any) any {
  if wrapped == nil {
    return host
  }
  return wrapped(directory, host)
}
