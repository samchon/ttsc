// Package libraryfixture lets the many small Programs of one test process take
// the default libraries from one parse.
//
// Only tests import it. A blank import is enough: it covers every host the
// driver makes in that process.
package libraryfixture

import (
  "path/filepath"
  "strings"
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

// projects holds the wrap of each folder that a running test gave its own one,
// by the spelling of folderKey.
var projects sync.Map

func init() {
  compilerhost.WrapEvery(func(directory string, host any) any {
    wrap := Share
    projects.Range(func(folder, own any) bool {
      if key := folderKey(directory); key == folder || strings.HasPrefix(key, folder.(string)+"/") {
        wrap = own.(func(shimcompiler.CompilerHost) shimcompiler.CompilerHost)
        return false
      }
      return true
    })
    return wrap(host.(shimcompiler.CompilerHost))
  })
}

// Use has wrap make the host of every Program that works in folder or below it,
// until the test ends. Every other Program keeps the shared libraries, so the
// test can run beside others.
//
// @evidence contracts/common.md#principled-implementation The driver names the working directory of each Program, and a test's temporary folder is its own, so the folder identifies the test.
// @evidence contracts/common.md#clear-and-simple-design One map from a folder to its wrap.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No variable of the product changes, so nothing has to be put back for another test.
// @evidence contracts/common.md#meaningful-documentation Native prose states which Programs it covers and for how long.
// @evidence contracts/portability.md#os-neutral-implementation The folder is known by its given and by its physical spelling, because a temporary folder can lie behind a link or a short name.
// @evidence contracts/performance.md#efficient-algorithms A Program compares its folder with the few that running tests registered.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Share owns the reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources The cleanup of the test removes its folder.
func Use(t testing.TB, folder string, wrap func(shimcompiler.CompilerHost) shimcompiler.CompilerHost) {
  t.Helper()
  physical, err := filepath.EvalSymlinks(folder)
  if err != nil {
    t.Fatal(err)
  }
  for _, spelling := range []string{folder, physical} {
    key := folderKey(spelling)
    projects.Store(key, wrap)
    t.Cleanup(func() { projects.Delete(key) })
  }
}

// folderKey ignores case and the kind of the separators. Two temporary folders
// never differ in these alone.
func folderKey(folder string) string {
  return strings.ToLower(filepath.ToSlash(folder))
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

// ParseOwn lets the Programs that work in folder or below it parse their
// libraries themselves until the test ends. A case about the product's own
// sharing of parsed files calls it.
//
// @evidence contracts/common.md#principled-implementation The Programs get the very host the driver made, as in a process of the product.
// @evidence contracts/common.md#clear-and-simple-design One call before the first load of a test.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only the folder of the test is excepted, so the sharing of every other test stays.
// @evidence contracts/common.md#meaningful-documentation Native prose names the cases that need it.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Use owns the spelling of the folder.
// @evidenceExclude contracts/performance.md#efficient-algorithms One registration.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The calling test asks for the repeated parse on purpose.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Use removes the folder.
func ParseOwn(t testing.TB, folder string) {
  t.Helper()
  Use(t, folder, func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost { return host })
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
