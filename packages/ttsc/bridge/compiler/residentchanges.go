// gen_shims:hand-maintained

package compiler

import (
  "iter"
  "slices"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// replacedSources visits the previous versions of files whose text changed.
// A successful batch already identified each of these files (#3106). After
// a load, a removed file has no successor to compare against.
func replacedSources(
  program interface{ GetSourceFiles() []*ast.SourceFile },
  prior interface {
    GetSourceFileByPath(tspath.PathKey) *ast.SourceFile
  },
  replaced []*ast.SourceFile,
) iter.Seq[*ast.SourceFile] {
  if len(replaced) != 0 {
    return slices.Values(replaced)
  }
  return func(yield func(*ast.SourceFile) bool) {
    for _, file := range program.GetSourceFiles() {
      old := prior.GetSourceFileByPath(file.PathKey())
      if old != nil && old != file && old.Text() != file.Text() && !yield(old) {
        return
      }
    }
  }
}
