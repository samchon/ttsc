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
  for _, file := range program.GetSourceFiles() {
    if _, follows := reached[file.PathKey()]; (follows || everywhere) && !file.IsDeclarationFile {
      mark(file.PathKey())
    }
  }
}
