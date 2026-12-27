package driver

import (
  "context"
  "fmt"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that selecting a source cannot change another report (#3505).
//
//  1. Ask for a file that needs a missing global type before and after a full check.
//  2. Reverse the selection and repeat it with and without incremental diagnostics.
//  3. Edit a dependency and introduce a syntax error in separate sessions.
//  4. Check linked, missing and projected sources through the public accessors.
//
// @evidence contracts/testing.md#behavioral-verification Resident sessions answer individual and combined queries, then advance to a generation with a different stopping stage.
// @evidence contracts/testing.md#independent-expectations ES2022 lacks the disposable type required by using. A string cannot satisfy a number annotation. A missing expression prevents only its own file's selected semantic check.
// @evidence contracts/testing.md#distinguishing-cases Both query orders expose leaked global errors. The edit changes one file's report. Only full checks run the linked contributor. Missing and projected entries exercise compiler lookup.
// @evidence contracts/testing.md#execution-ownership TestSelectedDiagnostics runs in the Go driver package. The test closes each in-process session and owns the temporary projection snapshot.
func TestSelectedDiagnostics(t *testing.T) {
  for _, incremental := range []bool{false, true} {
    for _, fullFirst := range []bool{false, true} {
      t.Run(fmt.Sprintf("incremental=%v/fullFirst=%v", incremental, fullFirst), func(t *testing.T) {
        root := newMemoryProject(t)
        write := residentFixtureWriter(t, root)
        write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es2022"],"skipDefaultLibCheck":true,"target":"es2022"},"include":["src"]}`)
        a := write("src/alpha.ts", "declare const resource: { [Symbol.dispose](): void };\nexport function run(): void { using held = resource; }\n")
        b := write("src/beta.ts", "export const beta: number = 'beta';\n")
        session := openResidentSession(t, root, LoadProgramOptions{IncrementalDiagnostics: incremental})
        defer session.Close()
        program := session.Program()
        alpha, beta := program.SourceFile(a), program.SourceFile(b)
        if alpha == nil || beta == nil {
          t.Fatal("missing source")
        }
        both := func(label string, got []Diagnostic) {
          t.Helper()
          if !containsCode(got, 2318) || !containsCode(got, 2322) {
            t.Errorf("%s lost a diagnostic: %v", label, got)
          }
        }
        if fullFirst {
          both("initial report", program.Diagnostics())
        } else {
          got := program.DiagnosticsForFiles([]*ast.SourceFile{alpha})
          if !containsCode(got, 2318) || containsCode(got, 2322) {
            t.Fatalf("alpha alone returned %v", got)
          }
          if globals := program.TSProgram.GetGlobalDiagnostics(context.Background()); len(globals) != 0 {
            t.Errorf("selection changed the resident checker's globals: %v", globals)
          }
        }
        both("full report", program.Diagnostics())
        for _, files := range [][]*ast.SourceFile{{alpha, beta}, {beta, alpha}} {
          both("selection", program.DiagnosticsForFiles(files))
          got := program.DiagnosticsForFiles([]*ast.SourceFile{beta})
          if len(got) != 1 || got[0].Code != 2322 {
            t.Errorf("beta alone returned %v", got)
          }
          both("repeated report", program.Diagnostics())
        }

        session.Apply(a, "export const alpha = ;\n")
        got := program.DiagnosticsForFiles([]*ast.SourceFile{program.SourceFile(a), program.SourceFile(b)})
        if !containsCode(got, 1109) || !containsCode(got, 2322) || containsCode(got, 2318) {
          t.Errorf("mixed selection after edit returned %v", got)
        }
        if got := program.Diagnostics(); !containsCode(got, 1109) || containsCode(got, 2322) {
          t.Errorf("full syntax stage returned %v", got)
        }
      })
    }
  }
  t.Run("dependency", func(t *testing.T) {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", memoryConfig)
    a := write("src/a.ts", "export const value = 'wrong';")
    b := write("src/b.ts", "import { value } from './a'; export const checked: number = value;")
    session := newIncrementalSession(t, root)
    defer session.Close()
    program := session.Program()
    files := []*ast.SourceFile{program.SourceFile(b)}
    if got := program.DiagnosticsForFiles(files); !containsCode(got, 2322) {
      t.Fatalf("missing assignment error: %v", got)
    }
    session.Apply(a, "export const value = 1;")
    if got := program.DiagnosticsForFiles(files); len(got) != 0 {
      t.Fatalf("selection retained the previous dependency's error: %v", got)
    }
  })
  t.Run("linked", func(t *testing.T) {
    t.Setenv(linkedCheckDiagnosticsEnv, "1")
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", memoryConfig)
    path := write("src/a.ts", "export let value = false;\nexport const checked: number = value;\n")
    probe := &linkedDiagnosticsProbe{t: t}
    session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &[]PluginEntry{
      {Name: "probe", Stage: "check", Plugin: probe},
    }})
    defer session.Close()
    program := session.Program()
    probe.program = program
    file := program.TSProgram.GetSourceFile(tspath.RootedFilePath(path))
    for i := range 2 {
      if got := program.DiagnosticsForFiles([]*ast.SourceFile{file}); len(got) != 1 || got[0].Code != 2322 || probe.calls != i {
        t.Fatalf("selection returned %v after %d linked calls", got, probe.calls)
      }
      if got := program.Diagnostics(); !containsCode(got, 910001) || probe.calls != 1 {
        t.Fatalf("full report returned %v after %d linked calls", got, probe.calls)
      }
    }
  })
  t.Run("missing", func(t *testing.T) {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", memoryConfig)
    write("src/a.ts", "export const a: number = false;")
    session := newIncrementalSession(t, root)
    defer session.Close()
    program := session.Program()
    if got := program.DiagnosticsForFiles([]*ast.SourceFile{program.SourceFile("missing.ts")}); len(got) != 0 {
      t.Fatalf("missing source selected the project: %v", got)
    }
  })
  t.Run("projected", func(t *testing.T) {
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", memoryConfig)
    path := write("src/a.ts", "export const a: number = false;")
    t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
    t.Setenv("TTSC_COMPILATION_SNAPSHOT", write("snapshot.json", `{"version":1,"id":"selected","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`))
    session := openResidentSession(t, root, LoadProgramOptions{SourceOutput: true, SingleThreaded: true, LinkedPlugins: &[]PluginEntry{
      {Name: "clone", Stage: "transform", Plugin: selectedProjection{}},
    }})
    defer session.Close()
    program := session.Program()
    files := program.SourceFiles()
    original := program.SourceFile(path)
    if len(files) != 1 || original == nil || files[0] == original {
      t.Fatal("the projection must return a separate source tree")
    }
    got := program.DiagnosticsForFiles(files)
    if len(got) != 1 || got[0].Code != 2322 || got[0].raw == nil || got[0].raw.File() != original {
      t.Fatalf("projected source returned %v", got)
    }
  })
}

type selectedProjection struct {
  planProgramHook
  planCheckHook
}

func (selectedProjection) SourceTransform(ctx PluginContext) (func(*ast.SourceFile) *ast.SourceFile, error) {
  ctx.ReportDependenciesComplete()
  factory := ast.NewNodeFactory(ast.NodeFactoryHooks{})
  return func(file *ast.SourceFile) *ast.SourceFile {
    return file.Clone(factory).AsSourceFile()
  }, nil
}
