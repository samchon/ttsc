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
// hundreds of times. Product code never assigns it.
var Wrap = func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost { return host }
