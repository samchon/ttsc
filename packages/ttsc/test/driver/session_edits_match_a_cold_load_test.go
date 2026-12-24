package driver_test

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverSessionEditsMatchAColdLoad verifies that a resident session answers
// each edit as a new load of the same text would, and parses only what the edit
// requires.
//
// The compiler replaces one file in place only while its imports stay put;
// otherwise it builds a new Program. In both cases the checker belongs to the
// old one, so a session that keeps it reports the types of the text before. A
// new Program must still take the files that were already parsed, as tsc's watch
// does, or each import edit costs a cold load.
//
//  1. Open a session with a source preamble on three listed files, one of them
//     with a type error, and a fourth on disk that nothing imports.
//  2. Edit a body so that it breaks its own type. Require an update in place, the
//     edited text behind the preamble, and the new finding.
//  3. Import the fourth file and misuse it. Require a new Program, the same
//     parsed trees of the unchanged files, and the new members.
//  4. Require the findings of a cold load of the same texts.
//
// @evidence contracts/testing.md#behavioral-verification One Session takes both edits through Apply; its result, source texts, SourceFile pointers and diagnostics are read after each.
// @evidence contracts/testing.md#independent-expectations A moved import cannot be replaced in place and an unchanged text needs no parse. Each finding follows from an authored assignment, and a second session loads the final texts from disk.
// @evidence contracts/testing.md#distinguishing-cases A body edit stands beside an import edit; kept trees beside the edited and the added one; an old finding in an unchanged file beside one from each edit.
// @evidence contracts/testing.md#execution-ownership This Go unit opens and closes two sessions over one temporary project in process.
func TestDriverSessionEditsMatchAColdLoad(t *testing.T) {
  const preamble = "declare const injected: number;\n"
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"strict":true,"noEmit":true},"files":["a.ts","b.ts","c.ts"]}`)
  writeProjectFile(t, root, "a.ts", "import { b } from \"./b\";\nexport const a: number = b();\n")
  writeProjectFile(t, root, "b.ts", "export function b(): number {\n  return 1;\n}\n")
  writeProjectFile(t, root, "c.ts", "export const c: boolean = 1;\n")
  writeProjectFile(t, root, "d.ts", "export const d: string = 'd';\n")
  path := func(name string) string { return filepath.Join(root, name) }
  open := func() *driver.Session {
    t.Helper()
    session, diagnostics, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true, SourcePreamble: preamble})
    if err != nil || session == nil {
      t.Fatalf("open: %v %v", err, diagnostics)
    }
    t.Cleanup(func() { _ = session.Close() })
    return session
  }
  findings := func(session *driver.Session) []string {
    var out []string
    for _, diagnostic := range session.Program().Diagnostics() {
      out = append(out, filepath.Base(diagnostic.File)+": "+strings.SplitN(diagnostic.Message, "\n", 2)[0])
    }
    slices.Sort(out)
    return out
  }

  session := open()
  want := []string{"c.ts: Type 'number' is not assignable to type 'boolean'."}
  if got := findings(session); !slices.Equal(got, want) {
    t.Fatalf("the first load found %q", got)
  }

  body := "export function b(): number {\n  return 'bad';\n}\n"
  if !session.Apply(path("b.ts"), body) {
    t.Fatal("a body edit built a new Program")
  }
  if text, ok := session.SourceText(path("b.ts")); !ok || text != preamble+body {
    t.Fatalf("the edited source reads %q", text)
  }
  want = append([]string{"b.ts: Type 'string' is not assignable to type 'number'."}, want...)
  if got := findings(session); !slices.Equal(got, want) {
    t.Fatalf("after the body edit the session found %q", got)
  }

  before := session.Program()
  kept := map[string]any{"b.ts": before.SourceFile(path("b.ts")), "c.ts": before.SourceFile(path("c.ts"))}
  if before.SourceFile(path("d.ts")) != nil {
    t.Fatal("nothing imports d.ts yet")
  }
  imported := "import { b } from \"./b\";\nimport { d } from \"./d\";\nexport const a: number = d;\nexport const other = b();\n"
  if session.Apply(path("a.ts"), imported) {
    t.Fatal("a moved import was replaced in place")
  }
  after := session.Program()
  for name, file := range kept {
    if any(after.SourceFile(path(name))) != file {
      t.Errorf("%s was parsed again", name)
    }
  }
  if text, ok := session.SourceText(path("a.ts")); !ok || text != preamble+imported || after.SourceFile(path("d.ts")) == nil {
    t.Fatalf("the edited source reads %q", text)
  }
  want = append([]string{"a.ts: Type 'string' is not assignable to type 'number'."}, want...)
  if got := findings(session); !slices.Equal(got, want) {
    t.Errorf("after the import edit the session found %q", got)
  }

  writeProjectFile(t, root, "a.ts", imported)
  writeProjectFile(t, root, "b.ts", body)
  if got, cold := findings(session), findings(open()); !slices.Equal(got, cold) {
    t.Errorf("the session found %q and a cold load %q", got, cold)
  }
}
