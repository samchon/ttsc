//go:build !js || !wasm

package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestConfigMatchSharesFreshSourcePaths verifies that selection and rule
// matching agree on a source observed in this cycle, even if its alias moves.
//
//  1. Select a batch through an alias, check Program order, then redirect it.
//  2. Match the source with the current cycle's observation.
//  3. Require a new cycle to see the new target despite the resident index.
//
// @evidence contracts/testing.md#behavioral-verification Exercises physical path selection and config matching on a real link or junction.
// @evidence contracts/testing.md#independent-expectations The fixture chooses both targets and moves the link between selection and matching.
// @evidence contracts/testing.md#distinguishing-cases The same spelling is resolved within the original cycle and in a new cycle with a retained Program.
// @evidence contracts/testing.md#execution-ownership The lint host test owns the directories and removes the native link before temporary tree cleanup.
func TestConfigMatchSharesFreshSourcePaths(t *testing.T) {
  root := realProjectPath(t.TempDir())
  first, second := filepath.Join(root, "first"), filepath.Join(root, "second")
  for _, dir := range []string{first, second} {
    writeFile(t, filepath.Join(dir, "a.ts"), "export {};")
  }
  alias := filepath.Join(root, "alias")
  linkWorkspaceDirectory(t, alias, first)
  defer os.Remove(alias)
  file := filepath.Join(alias, "a.ts")
  // More than one batch for each of the eight workers that resolve paths.
  for i := range 32 {
    writeFile(t, filepath.Join(first, fmt.Sprintf("source%d.ts", i)), "export {};")
  }
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true},"include":["alias/*.ts"]}`)
  p, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || p == nil {
    t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
  }
  defer p.close()
  p.cycleMemo = &cycleMemo{}
  partition := p.partitionWorkspaceLintSources(nil)
  if len(partition.consumer) != 33 {
    t.Fatalf("selected %d sources", len(partition.consumer))
  }
  for i, source := range partition.consumer {
    name := filepath.FromSlash(string(source.FileName()))
    if source != p.tsProgram.SourceFiles()[i] || p.resolvePhysicalPath(name) != filepath.Join(first, filepath.Base(name)) {
      t.Fatalf("unexpected selection at %d: %s -> %s", i, name, p.resolvePhysicalPath(name))
    }
  }
  if err := os.Remove(alias); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, alias, second)
  match := func() string {
    ctx := configMatchContext{fileName: filepath.ToSlash(file), memo: p.cycleMemo}
    return ctx.resolveFile(ctx.fileName)
  }
  if match() != filepath.Join(first, "a.ts") {
    t.Fatal("matching repeated the selection's physical lookup")
  }
  p.cycleMemo = &cycleMemo{}
  if match() != filepath.Join(second, "a.ts") {
    t.Fatal("matching reused a previous cycle's physical lookup")
  }
}
