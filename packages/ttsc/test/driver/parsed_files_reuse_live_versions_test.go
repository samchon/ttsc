package driver_test

import (
  "path/filepath"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverParsedFilesReuseLiveVersions verifies that a shared parse cache
// can take either version of a source while the corresponding Program owns it.
//
//  1. Load the original text, edit it, and load the new text over one cache.
//  2. Load a third text and require its own tree.
//  3. Switch between the first two while keeping every Program and compare trees.
//
// @evidence contracts/testing.md#behavioral-verification Real loads consult a shared parse cache and expose each SourceFile.
// @evidence contracts/testing.md#independent-expectations The authored text and a live Program of that version identify each expected AST.
// @evidence contracts/testing.md#distinguishing-cases The changed bytes require a new AST and both later reads require the appropriate existing AST.
// @evidence contracts/testing.md#execution-ownership The test owns the source on disk and closes every Program it loads.
func TestDriverParsedFilesReuseLiveVersions(t *testing.T) {
  root := t.TempDir()
  const original = "export const value = 1;\n"
  const edited = "export const value = 2;\n"
  const name = "index.ts"
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[]},"files":["index.ts"]}`)
  cache := shimcompiler.NewParsedFileCache()
  load := func(text string) *driver.Program {
    t.Helper()
    writeProjectFile(t, root, name, text)
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ParsedFiles: cache})
    if err != nil || len(diagnostics) != 0 || program == nil {
      t.Fatalf("load: %v %v", err, diagnostics)
    }
    t.Cleanup(func() { _ = program.Close() })
    return program
  }
  file := filepath.Join(root, name)
  first := sourceFile(t, load(original), file)
  second := sourceFile(t, load(edited), file)
  if first == second || first.Text() != original || second.Text() != edited {
    t.Fatal("the changed text must produce a different tree")
  }
  // A third text meets two live versions, neither of which has it.
  const again = "export const value = 3;\n"
  if third := sourceFile(t, load(again), file); third.Text() != again {
    t.Fatalf("the cache answered another text's tree: %q", third.Text())
  }
  if got := sourceFile(t, load(original), file); got != first {
    t.Fatal("the cache discarded the live tree of the original text")
  }
  if got := sourceFile(t, load(edited), file); got != second {
    t.Fatal("the cache discarded the live tree of the edited text")
  }
}
