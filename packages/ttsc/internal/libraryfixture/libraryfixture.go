// Package libraryfixture lets the many small Programs of one test process take
// the default libraries from one parse.
//
// Only tests import it. A blank import is enough: it covers every host the
// driver makes in that process.
package libraryfixture

import (
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  "github.com/samchon/ttsc/packages/ttsc/internal/compilerhost"
)

// libraries holds each parsed default library by the options it was parsed
// under. The compiler carries the text, so a parsed one never becomes stale.
var libraries sync.Map

func init() {
  Use(Share)
}

// Use has wrap make the host of every Program from now on. A nil wrap leaves
// each host as the driver made it.
//
// @evidence contracts/common.md#principled-implementation The driver passes a CompilerHost and takes one back, so both conversions name the type the seam states.
// @evidence contracts/common.md#clear-and-simple-design One function gives the untyped seam its type for every test.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Another type on either side panics instead of being passed over.
// @evidence contracts/common.md#meaningful-documentation Native prose states how long it holds and what nil means.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Assigning the seam performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Share owns the reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The seam holds one function until the next call.
func Use(wrap func(shimcompiler.CompilerHost) shimcompiler.CompilerHost) {
  if wrap == nil {
    compilerhost.Wrap = nil
    return
  }
  compilerhost.Wrap = func(host any) any { return wrap(host.(shimcompiler.CompilerHost)) }
}

// Share wraps host so it takes each default library from the process's one
// parse and leaves every other file to host.
//
// @evidence contracts/common.md#principled-implementation A default library's text is part of the compiler and its key is the compiler's own parse options, so one tree is the tree any host would parse. Binding happens once per file, as in the compiler's language server.
// @evidence contracts/common.md#clear-and-simple-design One host wrapper over one map.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The compiler's own predicate selects the bundled files; a project's files are always parsed by host.
// @evidence contracts/common.md#meaningful-documentation Native prose states what is shared and what is not.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Bundled addresses are the compiler's virtual names.
// @evidence contracts/performance.md#efficient-algorithms One map lookup per library; concurrent first requests wait for one parse.
// @evidence contracts/performance.md#reuse-equivalent-work Each library is parsed and bound once per test process.
// @evidence contracts/performance.md#bound-retention-and-release-resources The libraries live as long as the test process, one tree for each distinct set of parse options.
func Share(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
  return sharedLibraryHost{host}
}

// ParseOwn lets the Programs of one sequential test parse their libraries
// themselves. A case about the product's own sharing of parsed files calls it.
//
// @evidence contracts/common.md#principled-implementation The product's own value of the seam is put back for the test, and the shared one afterwards.
// @evidence contracts/common.md#clear-and-simple-design One call at the start of a test.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The test's cleanup restores the seam, so no later test runs without the sharing.
// @evidence contracts/common.md#meaningful-documentation Native prose names the sequential requirement and the cases that need it.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Assigning the seam performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Two assignments.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The calling test asks for the repeated parse on purpose.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func ParseOwn(t testing.TB) {
  Use(nil)
  t.Cleanup(func() { Use(Share) })
}

type sharedLibraryHost struct{ shimcompiler.CompilerHost }

func (h sharedLibraryHost) GetSourceFile(options shimast.SourceFileParseOptions) *shimast.SourceFile {
  if !bundled.IsBundled(string(options.FileName)) {
    return h.CompilerHost.GetSourceFile(options)
  }
  parse, _ := libraries.LoadOrStore(options, sync.OnceValue(func() *shimast.SourceFile {
    return h.CompilerHost.GetSourceFile(options)
  }))
  return parse.(func() *shimast.SourceFile)()
}
