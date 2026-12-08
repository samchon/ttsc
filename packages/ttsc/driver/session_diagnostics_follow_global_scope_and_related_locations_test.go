package driver

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
)

// TestSessionDiagnosticsFollowGlobalScopeAndRelatedLocations verifies a
// resident Session's reused diagnostics still equal a cold load's when an edit
// removes a file from the global scope, and when an edit moves the location of
// an unchanged file's related information (#2011).
//
// TypeScript-Go 7.0 kept the diagnostics of files that used a script's globals
// after that script became a module or retyped them, so the watch reported a
// pass a cold check fails. Upstream also reuses an unaffected file's diagnostic object when the
// change left declarations alone, so its related information named the
// changed file's previous positions and SourceFile.
//
//  1. Check a project where `user.ts` reads a global that `globals.ts`
//     declares, then make `globals.ts` a module: the resident report equals a
//     cold load's, which reports the missing name. Retype the global instead,
//     both in a global script and in a module's `declare global`: the report
//     equals a cold load's, which reports the mismatch in `user.ts`.
//  2. Edit a JSON module's values three times, retype a type through an
//     intermediate under assumeChangesOnlyAffectDirectDependencies, and drop
//     and restore a global script and a module through a rebuild: each report
//     equals a cold load's.
//  3. Check `a.ts`, whose error relates to `Foo` in `b.ts`; twice insert lines
//     above `Foo`: every report equals a cold load's, and every related
//     location names the current SourceFile at the cold position.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics and are compared with a cold LoadProgram, including the raw related information's file and position.
// @evidence contracts/testing.md#independent-expectations Cold loads of the same files supply every expected diagnostic, position and related location.
// @evidence contracts/testing.md#distinguishing-cases A global script turned module and a retyped global (script and declare global) exercise the two 7.0 global-scope gaps; JSON value edits, an indirect dependent under assumeChangesOnlyAffectDirectDependencies and global scripts dropped or added by a rebuild exercise the JSON-signature, option and added-or-deleted refusals; declaration-preserving edits above a related declaration exercise the related-information refusal, and the second edit is the one whose signature stays unchanged.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary projects with in-process Sessions that the test closes; no native binary starts.
func TestSessionDiagnosticsFollowGlobalScopeAndRelatedLocations(t *testing.T) {
  t.Run("global scope lost", func(t *testing.T) {
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
    globals := write("src/globals.ts", "declare var shared: number;\n")
    write("src/user.ts", "export const x: number = shared;\n")
    session := newIncrementalSession(t, root)
    defer session.Close()
    assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

    moduleText := "export {};\ndeclare var shared: number;\n"
    write("src/globals.ts", moduleText)
    session.Apply(globals, moduleText)
    current := session.Program().Diagnostics()
    if !containsCode(current, 2304) {
      t.Fatalf("a global made module-local must leave its user unresolved: %v", current)
    }
    assertMatchesCold(t, root, "global script made a module", session.Program(), current)
  })

  for _, global := range []struct{ name, before, after string }{
    {"global script retyped", "declare var shared: number;\n", "declare var shared: string;\n"},
    {"declare global retyped", "export {};\ndeclare global {\n  var shared: number;\n}\n", "export {};\ndeclare global {\n  var shared: string;\n}\n"},
  } {
    t.Run(global.name, func(t *testing.T) {
      root := t.TempDir()
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
      globals := write("src/globals.ts", global.before)
      write("src/user.ts", "export const x: number = shared;\n")
      session := newIncrementalSession(t, root)
      defer session.Close()
      assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

      write("src/globals.ts", global.after)
      session.Apply(globals, global.after)
      report := session.Program().Diagnostics()
      if !containsCode(report, 2322) {
        t.Fatalf("a retyped global must fail its user: %v", report)
      }
      assertMatchesCold(t, root, global.name, session.Program(), report)
    })
  }

  t.Run("json values retyped", func(t *testing.T) {
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"resolveJsonModule":true,"module":"esnext","moduleResolution":"bundler","esModuleInterop":true},"include":["src"]}`)
    data := write("src/data.json", `{"x": 1}`)
    write("src/user.ts", "import data from \"./data.json\";\nexport const n: number = data.x;\n")
    session := newIncrementalSession(t, root)
    defer session.Close()
    assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())
    for index, text := range []string{`{"x": 3}`, `{"x": "s"}`, `{"x": 4}`} {
      write("src/data.json", text)
      session.Apply(data, text)
      assertMatchesCold(t, root, fmt.Sprintf("json edit %d", index), session.Program(), session.Program().Diagnostics())
    }
  })

  t.Run("changes assumed to affect direct dependencies only", func(t *testing.T) {
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"assumeChangesOnlyAffectDirectDependencies":true},"include":["src"]}`)
    a := write("src/a.ts", "export type T = number;\n")
    write("src/b.ts", "import type { T } from \"./a\";\nexport type U = T;\n")
    write("src/c.ts", "import type { U } from \"./b\";\nexport const x: U = 1;\n")
    session := newIncrementalSession(t, root)
    defer session.Close()
    assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())
    text := "export type T = string;\n"
    write("src/a.ts", text)
    session.Apply(a, text)
    report := session.Program().Diagnostics()
    if !containsCode(report, 2322) {
      t.Fatalf("an indirect dependent must fail: %v", report)
    }
    assertMatchesCold(t, root, "retyped through an intermediate", session.Program(), report)
  })

  t.Run("global scripts moved in and out by a rebuild", func(t *testing.T) {
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"files":["src/main.ts"]}`)
    write("src/globals.ts", "declare var shared: number;\n")
    write("src/helper.ts", "export const helper = 1;\n")
    write("src/user.ts", "export const x: number = shared;\n")
    with := "import \"./helper\";\nimport \"./globals\";\nimport \"./user\";\n"
    main := write("src/main.ts", with)
    session := newIncrementalSession(t, root)
    defer session.Close()
    assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

    without := "import \"./user\";\n"
    write("src/main.ts", without)
    session.Apply(main, without)
    report := session.Program().Diagnostics()
    if !containsCode(report, 2304) {
      t.Fatalf("dropping the global script must leave its user unresolved: %v", report)
    }
    assertMatchesCold(t, root, "global script and module dropped", session.Program(), report)

    write("src/main.ts", with)
    session.Apply(main, with)
    assertMatchesCold(t, root, "global script added back", session.Program(), session.Program().Diagnostics())
  })

  t.Run("global script merged in by a rebuild", func(t *testing.T) {
    // A diagnostic-free file gains an error only through a global script the
    // rebuild adds: the added declaration merges into its interface.
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"files":["src/main.ts"]}`)
    write("src/extra.ts", "interface Foo {\n  b: string;\n}\n")
    write("src/user.ts", "export {};\ndeclare global {\n  interface Foo {\n    a: number;\n  }\n}\nexport const f: Foo = { a: 1 };\n")
    main := write("src/main.ts", "import \"./user\";\n")
    session := newIncrementalSession(t, root)
    defer session.Close()
    assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

    with := "import \"./user\";\nimport \"./extra\";\n"
    write("src/main.ts", with)
    session.Apply(main, with)
    report := session.Program().Diagnostics()
    if !containsCode(report, 2741) {
      t.Fatalf("the merged interface must fail the user: %v", report)
    }
    assertMatchesCold(t, root, "global script merged in", session.Program(), report)
  })

  t.Run("related locations", func(t *testing.T) {
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
    declaration := "export interface Foo {\n  a: string;\n}\n"
    b := write("src/b.ts", declaration)
    write("src/a.ts", "import type { Foo } from \"./b\";\nexport const f: Foo = {};\n")
    session := newIncrementalSession(t, root)
    defer session.Close()
    assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

    for index, padding := range []string{"\n\n", "\n\n\n\n\n\n"} {
      text := padding + declaration
      write("src/b.ts", text)
      session.Apply(b, text)
      assertMatchesCold(t, root, []string{"first insertion", "second insertion"}[index], session.Program(), session.Program().Diagnostics())
    }
  })
}

func residentFixtureWriter(t *testing.T, root string) func(name, text string) string {
  return func(name, text string) string {
    t.Helper()
    file := filepath.Join(root, name)
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
}

func newIncrementalSession(t *testing.T, root string) *Session {
  t.Helper()
  session, diags, err := NewSession(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true, IncrementalDiagnostics: true})
  if err != nil || session == nil {
    t.Fatalf("NewSession: %v %v", err, diags)
  }
  return session
}

func containsCode(diagnostics []Diagnostic, code int32) bool {
  for _, diagnostic := range diagnostics {
    if diagnostic.Code == code {
      return true
    }
  }
  return false
}

// assertMatchesCold requires resident, program's one report for this
// generation, to equal a cold load's, including each raw diagnostic's related
// locations, and requires every location to name program's current
// SourceFile. A Program answers once per generation, as a host asks: upstream
// skips the semantic stage when asked again after it found a global
// diagnostic.
func assertMatchesCold(t *testing.T, root, label string, program *Program, resident []Diagnostic) {
  t.Helper()
  cold, _, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true})
  if err != nil || cold == nil {
    t.Fatalf("%s: cold load: %v", label, err)
  }
  defer cold.Close()
  expected := cold.Diagnostics()
  if len(expected) != len(resident) {
    t.Fatalf("%s: resident %d diagnostics, cold %d\nresident=%v\ncold=%v", label, len(resident), len(expected), resident, expected)
  }
  for index := range expected {
    want, got := expected[index], resident[index]
    if want.File != got.File || want.Line != got.Line || want.Column != got.Column || want.Code != got.Code || want.Message != got.Message {
      t.Fatalf("%s: diagnostic %d = %+v, cold %+v", label, index, got, want)
    }
    if (want.raw == nil) != (got.raw == nil) {
      t.Fatalf("%s: diagnostic %d raw presence differs", label, index)
    }
    if want.raw != nil {
      assertRelatedMatches(t, label, program, want.raw.RelatedInformation(), got.raw.RelatedInformation())
    }
  }
}

func assertRelatedMatches(t *testing.T, label string, program *Program, want, got []*ast.Diagnostic) {
  t.Helper()
  if len(want) != len(got) {
    t.Fatalf("%s: %d related locations, cold %d", label, len(got), len(want))
  }
  for index := range want {
    if want[index].Pos() != got[index].Pos() || want[index].Len() != got[index].Len() {
      t.Fatalf("%s: related location %d at %d+%d, cold %d+%d", label, index, got[index].Pos(), got[index].Len(), want[index].Pos(), want[index].Len())
    }
    if file := got[index].File(); file != nil && program.TSProgram.GetSourceFile(file.FileName()) != file {
      t.Fatalf("%s: related location %d names a previous generation's %s", label, index, file.FileName())
    }
    assertRelatedMatches(t, label, program, want[index].RelatedInformation(), got[index].RelatedInformation())
  }
}
