//go:build !noembed

package linthost

import (
  "encoding/json"
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestProjectSourceSelectionPreservesExplicitBundledRoots verifies that an
// explicitly selected virtual library remains owned while other compiler
// libraries remain outside the project's read and write populations.
//
// An official library has an address and no file. A rule that took it for a file
// of the project would report on, and rewrite, what nobody can edit.
//
//  1. Load a project whose `files` name its own source and one library.
//  2. Require exactly those two from each list of the project's sources.
//  3. Pass findings of the named library, of another loaded one and without a file, and require the first alone.
//
// @evidence contracts/testing.md#behavioral-verification Actual Program loading includes multiple bundled libraries, but every source projection retains exactly the authored main.ts and explicitly selected lib.es5.d.ts, once each; writable findings retain the selected library and reject a loaded unselected library and a report without a file.
// @evidence contracts/testing.md#independent-expectations The authored files list independently selects one native source and one official bundled address; literal lib.es5.d.ts and main.ts identities establish membership rather than a second projection algorithm.
// @evidence contracts/testing.md#distinguishing-cases Explicit bundled-root inclusion contrasts other demonstrably loaded bundled libraries; the native main.ts control preserves ordinary ownership. Separate native-alias cases own physical spelling equivalence.
// @evidence contracts/testing.md#execution-ownership This public Go unit requires embedded libraries and invokes the source projections and the writable guard in process over temporary config/source inputs, without an installed package, product subprocess or native build. Native noembed ownership belongs to the native source-selection units.
func TestProjectSourceSelectionPreservesExplicitBundledRoots(t *testing.T) {
  root := t.TempDir()
  library := shimtspath.ResolveFile(bundled.LibPath(), "lib.es5.d.ts")
  config, err := json.Marshal(map[string]any{
    "compilerOptions": map[string]any{"target": "ES2022", "strict": true},
    "files":           []string{"main.ts", string(library)},
  })
  if err != nil {
    t.Fatal(err)
  }
  writeFile(t, filepath.Join(root, "tsconfig.json"), string(config))
  writeFile(t, filepath.Join(root, "main.ts"), "export const owned = 1;\n")
  prog, diags, err := loadFixtureProgram(t, root, loadProgramOptions{})
  if err != nil || len(diags) != 0 {
    t.Fatalf("load: err=%v diagnostics=%v", err, diags)
  }
  defer prog.close()
  bundledFiles := 0
  var excluded *Finding
  for _, file := range prog.tsProgram.SourceFiles() {
    if bundled.IsBundled(string(file.FileName())) {
      bundledFiles++
      if file.FileName() != library && excluded == nil {
        excluded = &Finding{File: file}
      }
    }
  }
  if bundledFiles < 2 {
    t.Fatalf("negative-control libraries were not loaded: %d", bundledFiles)
  }
  for name, sources := range map[string]func() []*shimast.SourceFile{
    "lint":  prog.userSourceFiles,
    "write": prog.projectSourceFiles,
    "workspace": func() []*shimast.SourceFile {
      return prog.partitionWorkspaceLintSources(func(string, bool) (string, bool) { return "", true }).consumer
    },
  } {
    var files []string
    for _, file := range sources() {
      files = append(files, filepath.ToSlash(string(file.FileName())))
    }
    expectedMain := filepath.ToSlash(filepath.Join(root, "main.ts"))
    if len(files) != 2 || !slices.Contains(files, expectedMain) || !slices.Contains(files, string(library)) {
      t.Errorf("%s source membership=%v, want main.ts and explicit %s", name, files, library)
    }
  }
  selected := &Finding{File: prog.tsProgram.GetSourceFile(library)}
  if selected.File == nil || excluded == nil {
    t.Fatal("selected and unselected writable controls must both be loaded")
  }
  if got := prog.projectWritableFindings([]*Finding{selected, excluded, {Message: "a report without a file"}}); len(got) != 1 || got[0] != selected {
    t.Errorf("writable findings=%v, want only the explicitly selected bundled library", got)
  }
}
