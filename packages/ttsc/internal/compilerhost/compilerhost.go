// Package compilerhost holds the one place where every compiler host of this
// module can be seen before a Program reads through it.
//
// WARNING: it imports nothing. Every plugin build compiles it, and a package
// that imports the compiler waits for all of it, reads its types and holds up
// the driver above, however small it is.
package compilerhost

// Wrap, when set, gets each host the driver makes, below every parse cache and
// count of the product, and returns the one to use. Both are the compiler's
// CompilerHost. The product leaves it nil. The module's tests set it through
// internal/libraryfixture, because hundreds of small projects in one process
// would otherwise parse the default libraries hundreds of times.
var Wrap func(host any) any
