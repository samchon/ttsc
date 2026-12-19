package driver

import (
  "fmt"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
)

// TestSessionDiagnosticsRecheckOnlyOwnersOfStaleLocations verifies a resident
// Session checks an edited file and the files whose stored diagnostics point
// into it, and no other file (#2132).
//
// Upstream copies an unaffected file's diagnostics with their related locations
// unchanged. One persisting error that pointed into an edited file made ttsc
// discard every stored result, so each body edit checked the whole Program.
//
//  1. Load a provider, two consumers whose errors point into it, a clean chain
//     of importers and unrelated erroneous files, and answer once.
//  2. Apply body edits that also move the declaration, repeatedly.
//  3. Require three checked files each time, a cold load's report, and the same
//     diagnostic object for every unrelated file.
//  4. Break the syntax and restore it: unrelated objects survive that too.
//
// @evidence contracts/testing.md#behavioral-verification Real Session generations answer, with the checked-file count and diagnostic identities read after each edit.
// @evidence contracts/testing.md#independent-expectations Three files is the provider plus its two erroneous consumers; the moved positions come from a cold load.
// @evidence contracts/testing.md#distinguishing-cases Two stale owners differ from clean importers of the same file and from unrelated errors, across repeated edits and a syntax error.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project with one in-process Session the test closes; no native binary starts.
func TestSessionDiagnosticsRecheckOnlyOwnersOfStaleLocations(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
  provider := func(body string) string {
    return body + "export interface Options { retries: number }\nexport function normalize(options: Options): Options {\n  return { retries: options.retries };\n}\n"
  }
  write("src/provider.ts", provider(""))
  for _, name := range []string{"one", "two"} {
    write("src/"+name+".ts", "import type { Options } from \"./provider\";\nexport const options: Options = { retries: \"3\" };\n")
  }
  write("src/clean0.ts", "import { normalize } from \"./provider\";\nexport const clean0 = normalize({ retries: 1 });\n")
  for index := 1; index < 5; index++ {
    write(fmt.Sprintf("src/clean%d.ts", index), fmt.Sprintf("export { clean%d as clean%d } from \"./clean%d\";\n", index-1, index, index-1))
  }
  for index := range 4 {
    write(fmt.Sprintf("src/unrelated%d.ts", index), "export const unrelated: number = \"unrelated\";\n")
  }
  session := newIncrementalSession(t, root)
  defer session.Close()
  objects := func(report []Diagnostic) map[string]*ast.Diagnostic {
    found := map[string]*ast.Diagnostic{}
    for _, diagnostic := range report {
      if name := filepath.Base(diagnostic.File); len(name) > 9 && name[:9] == "unrelated" {
        found[name] = diagnostic.raw
      }
    }
    return found
  }
  first := session.Program().Diagnostics()
  assertMatchesCold(t, root, "initial", session.Program(), first)
  unrelated := objects(first)
  if len(unrelated) != 4 {
    t.Fatalf("the fixture must report four unrelated errors: %v", first)
  }
  edit := func(label, text string, want int) {
    t.Helper()
    session.Apply(write("src/provider.ts", text), text)
    report := session.Program().Diagnostics()
    assertMatchesCold(t, root, label, session.Program(), report)
    if checked := session.Program().CheckedFiles(); checked != want {
      t.Fatalf("%s: checked %d files, want %d", label, checked, want)
    }
    for name, object := range objects(report) {
      if unrelated[name] != object {
        t.Fatalf("%s: %s was checked again", label, name)
      }
    }
  }
  moved := ""
  for revision := range 4 {
    moved += "// moved\n"
    edit(fmt.Sprintf("body edit %d", revision+1), provider(moved), 3)
  }
  edit("syntax error", provider(moved)+"export const broken: number = ;\n", 0)
  edit("restored", provider(moved+"\n"), 3)
}
