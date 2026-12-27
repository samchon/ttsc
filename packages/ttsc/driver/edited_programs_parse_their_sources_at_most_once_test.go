package driver

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that checks after a plugin edit parse the sources at most once and
// that a guarded emit needs no second parse (#3554).
//
// A check of edited trees reads the loaded text again. The normal build order
// must not pay for that, and later requests must share the result.
//
//  1. Emit with noEmitOnError, with and without build information. Require that
//     no source was parsed again.
//  2. Run the hook first, then ask for both reports and emit twice. Require one
//     additional Program for all of them.
//  3. Edit a source and require the session to drop that Program.
//
// @evidence contracts/testing.md#behavioral-verification Linked hooks, reports and emits run through the public Program and Session methods.
// @evidence contracts/testing.md#independent-expectations The report before the hooks holds every answer the guard needs. One generation has one loaded text.
// @evidence contracts/testing.md#distinguishing-cases The first order fails if the guard is checked after the edits. The second fails if each request parses again or if the edited trees are checked.
// @evidence contracts/testing.md#execution-ownership The session and the project live in memory and end with each case.
func TestEditedProgramsParseTheirSourcesAtMostOnce(t *testing.T) {
  for _, build := range []string{"false", "true"} {
    t.Run("build="+build, func(t *testing.T) {
      root := newMemoryProject(t)
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"incremental":`+build+`,"noEmitOnError":true,"strict":true,"declaration":true,"types":[],"lib":["es2015"],"skipDefaultLibCheck":true,"module":"commonjs","target":"es2020","rootDir":"src","outDir":"dist","paths":{"@/*":["./src/*"]}},"include":["src"]}`)
      dep := write("src/dep.ts", "export const trace = (): void => {};\n")
      index := write("src/index.ts", "import { trace } from \"@/dep\";\ninterface Added { one: number }\ntrace();\nexport const kept = 1;\n")
      open := func() *Session {
        plugins := []PluginEntry{{Name: "insert", Stage: "transform", Plugin: insertedExport{map[*ast.SourceFile]bool{}}}}
        return openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &plugins})
      }
      emit := func(p *Program) {
        t.Helper()
        written := 0
        _, got, err := p.EmitAllRaw(func(tspath.RootedFilePath, string, *compiler.WriteFileData) error {
          written++
          return nil
        })
        if err != nil || len(got) != 0 || written < 4 {
          t.Fatalf("emit wrote %d files: %v, %v", written, got, err)
        }
      }

      guarded := open()
      defer guarded.Close()
      emit(guarded.Program())
      if !guarded.Program().transformed || guarded.Program().parsed != nil {
        t.Fatal("a guarded emit parsed the sources again")
      }

      edited := open()
      defer edited.Close()
      p := edited.Program()
      if err := p.ApplyLinkedPlugins(); err != nil {
        t.Fatal(err)
      }
      if got := p.DiagnosticsForFiles([]*ast.SourceFile{p.SourceFile(index)}); len(got) != 0 {
        t.Fatalf("selected report: %v", got)
      }
      parsed := p.parsed
      if parsed == nil {
        t.Fatal("a check read the edited trees")
      }
      if got := p.Diagnostics(); len(got) != 0 {
        t.Fatalf("whole report: %v", got)
      }
      emit(p)
      emit(p)
      if p.parsed != parsed {
        t.Fatal("one generation was parsed again")
      }
      edited.Apply(dep, "export const trace = (): void => { return; };\n")
      if edited.Program().parsed != nil {
        t.Fatal("the next generation kept the previous sources")
      }
    })
  }
}
