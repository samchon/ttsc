package linthost

import (
  "strings"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// fixtureLibraries keeps the parsed default libraries of the package's fixtures.
// The parse cache refers to its files weakly, so the set keeps them alive.
var fixtureLibraries = struct {
  sync.Mutex
  files *shimcompiler.ParsedFileCache
  kept  map[*shimast.SourceFile]struct{}
}{files: shimcompiler.NewParsedFileCache(), kept: map[*shimast.SourceFile]struct{}{}}

// loadFixtureProgram loads the tsconfig.json of root as loadProgram does, over
// the default libraries an earlier fixture of the package parsed and bound.
//
// The projects of a check-serve process share their libraries the same way. A
// case about loading, parsing or releasing a Program calls loadProgram instead.
func loadFixtureProgram(t *testing.T, root string, options loadProgramOptions) (*program, []*shimast.Diagnostic, error) {
  t.Helper()
  options.parsedFiles = fixtureLibraries.files
  prog, diagnostics, err := loadProgram(root, "tsconfig.json", options)
  if prog != nil {
    fixtureLibraries.Lock()
    defer fixtureLibraries.Unlock()
    for _, file := range prog.tsProgram.SourceFiles() {
      if strings.HasPrefix(string(file.FileName()), "bundled:///") {
        fixtureLibraries.kept[file] = struct{}{}
      }
    }
  }
  return prog, diagnostics, err
}
