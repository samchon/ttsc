package linthost

import (
  "path"
  "path/filepath"
  "strings"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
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

// memoryProjectRoot is the directory of a project that exists in memory only.
// It is absolute on each system, and nothing is ever created there.
func memoryProjectRoot(t *testing.T) string {
  t.Helper()
  root, err := filepath.Abs("/ttsc-memory-project")
  if err != nil {
    t.Fatal(err)
  }
  return root
}

// loadMemoryProgram is loadFixtureProgram for a project given as texts by their
// slash-separated path from root. The config lists its files, because the
// overlay answers no directory listing.
func loadMemoryProgram(t *testing.T, root string, files map[string]string, options loadProgramOptions) (*program, []*shimast.Diagnostic, error) {
  t.Helper()
  overlay := memoryProjectFS{driver.NewOverlayFS(osvfs.FS()), map[string]struct{}{}}
  for name, text := range files {
    file := path.Join(filepath.ToSlash(root), name)
    overlay.Set(file, text)
    for directory := path.Dir(file); len(directory) >= len(root); directory = path.Dir(directory) {
      overlay.directories[strings.ToLower(directory)] = struct{}{}
    }
  }
  options.fs = overlay
  return loadFixtureProgram(t, root, options)
}

// memoryProjectFS adds the directories of the overlaid files, which module
// resolution asks for before it looks for a file.
type memoryProjectFS struct {
  *driver.OverlayFS
  directories map[string]struct{}
}

func (f memoryProjectFS) DirectoryExists(directory shimtspath.RootedDirectoryPath) bool {
  name := strings.ToLower(strings.TrimSuffix(string(directory), "/"))
  if _, ok := f.directories[name]; ok {
    return true
  }
  return f.OverlayFS.DirectoryExists(directory)
}
