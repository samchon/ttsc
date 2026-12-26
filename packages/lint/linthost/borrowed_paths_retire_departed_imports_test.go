//go:build !js || !wasm

package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestBorrowedPathsRetireDepartedImports verifies that a complete report of
// the importing file cannot certify the next Program's membership (#3231).
//
//  1. Borrow a Program with a stable root and one import.
//  2. Change only that root to select a different import each time.
//  3. Revisit an old directory after replacing it with a link.
//
// @evidence contracts/testing.md#behavioral-verification The host prepares its shared path index over real compiler generations using only the reported root edit.
// @evidence contracts/testing.md#independent-expectations The two active sources occupy distinct directories. Each rotation introduces exactly one new directory.
// @evidence contracts/testing.md#distinguishing-cases Equal file counts conceal replacement. A new physical target exposes reuse of the old directory even when its name returns.
// @evidence contracts/testing.md#execution-ownership One in-process Program owner and a temporary native tree supply every generation. No watcher or process runs.
func TestBorrowedPathsRetireDepartedImports(t *testing.T) {
  root := realProjectPath(t.TempDir())
  main := filepath.Join(root, "src", "main.ts")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"types":[],"noLib":true,"module":"ESNext","moduleResolution":"Bundler","preserveSymlinks":true},"files":["src/main.ts"]}`)
  branch := func(i int) string { return filepath.Join(root, fmt.Sprintf("d%d", i)) }
  edit := func(i int) {
    writeFile(t, main, fmt.Sprintf("export { value } from '../d%d/value';\n", i))
  }
  for i := range 9 {
    writeFile(t, filepath.Join(branch(i), "value.ts"), fmt.Sprintf("export const value = %d;\n", i))
  }
  edit(0)
  owner, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || owner == nil {
    t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
  }
  defer owner.close()
  var state LoadedProgramCheckState
  borrow := func(i int, first bool) *physicalPaths {
    t.Helper()
    if !first {
      edit(i)
      owner.applyChange(main)
    }
    paths := state.followPhysicalPaths(true, []string{main})
    previous := paths.work.directories
    borrowed := &program{cwd: root, borrowedChecker: true, tsProgram: owner.tsProgram, physicalPaths: paths}
    borrowed.prepareWorkspacePaths()
    if len(paths.directories) != 2 || paths.directories[branch(i)] == nil || paths.directories[filepath.Dir(main)] == nil {
      t.Fatalf("retained the departed import directory or missed d%d: %v", i, paths.directories)
    }
    want := 1
    if first {
      want = 2
    }
    if got := paths.work.directories - previous; got != want {
      t.Fatalf("resolved %d directories, want %d", got, want)
    }
    before := paths.work
    borrowed.prepareWorkspacePaths()
    if paths.work != before {
      t.Fatal("the same lease repeated physical lookups")
    }
    return paths
  }
  for i := range 8 {
    borrow(i, i == 0)
  }
  if err := os.Rename(branch(0), filepath.Join(root, "old")); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, branch(0), branch(8))
  t.Cleanup(func() { _ = os.Remove(branch(0)) })
  if got := borrow(0, false).resolve(filepath.Join(branch(0), "value.ts")); got != filepath.Join(branch(8), "value.ts") {
    t.Fatalf("the returning directory resolved to %s", got)
  }
}
