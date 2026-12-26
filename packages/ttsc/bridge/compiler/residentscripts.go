// gen_shims:hand-maintained

package compiler

import (
  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// forEachReachedScript selects current source paths for JavaScript scheduling.
// Global scope crosses module boundaries even without an import edge.
func forEachReachedScript(
  program interface {
    GetSourceFiles() []*ast.SourceFile
    GetSourceFileByPath(tspath.PathKey) *ast.SourceFile
  },
  reached map[tspath.PathKey]struct{},
  everywhere bool,
  mark func(tspath.PathKey),
) {
  if everywhere {
    for _, file := range program.GetSourceFiles() {
      if !file.IsDeclarationFile {
        mark(file.PathKey())
      }
    }
    return
  }
  // The reverse index already found every path to visit (#3094). Keep
  // the same membership as a walk of current files, even for alias keys.
  for path := range reached {
    file := program.GetSourceFileByPath(path)
    if file != nil && file.PathKey() == path && !file.IsDeclarationFile {
      mark(path)
    }
  }
}
