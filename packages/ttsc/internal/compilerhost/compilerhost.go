// Package compilerhost holds the one place where every compiler host of this
// module can be seen before a Program reads through it.
package compilerhost

import (
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// Wrap sees each host the driver makes, below every parse cache and count of
// the product. The product leaves it as it is, so a host stays itself. The
// module's tests replace it through internal/libraryfixture, because hundreds
// of small projects in one process would otherwise parse the default libraries
// hundreds of times.
//
// @evidence contracts/common.md#principled-implementation The hosts pass one named seam of this module; no compiler method is replaced.
// @evidence contracts/common.md#clear-and-simple-design One function value, identity in the product, serves every package that loads a Program.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Product code never assigns it, so no answer of the product depends on it.
// @evidence contracts/common.md#meaningful-documentation Native prose states the position below the caches, the product's value and the one replacement.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Passing a host on performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The product's value returns its argument.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The product's parse caches decide reuse above this seam.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The seam retains no host.
var Wrap = func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost { return host }
