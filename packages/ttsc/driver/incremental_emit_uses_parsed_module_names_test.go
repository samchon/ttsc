package driver

import (
  "encoding/json"
  "path/filepath"
  "reflect"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/printer"
  "github.com/microsoft/typescript-go/shim/tspath"
)

type moduleNameRewrite struct{ changed *ast.Node }

func (hook *moduleNameRewrite) ApplyProgram(p *Program, _ PluginContext) error {
  for _, file := range p.SourceFiles() {
    for _, node := range slices.Concat(file.Imports(), file.ModuleAugmentations) {
      if node.Kind == ast.KindStringLiteral && node.Text() == "@/dep" {
        node.AsStringLiteral().Text = "./dep"
        node.Flags |= ast.NodeFlagsSynthesized
        node.Loc = core.UndefinedTextRange()
        hook.changed = node
      }
    }
  }
  return nil
}

// Verifies that incremental checks use parsed module names after edits (#3536).
//
//  1. Emit a mapped import with and without a rewrite on separate programs.
//  2. Repeat after diagnostics, after a linked check and with a type error.
//  3. Compare references and errors, allowing new declaration signatures.
//  4. Require the edited names during writes and on the returned trees.
//
// @evidence contracts/testing.md#behavioral-verification The driver runs a linked hook, emits through three entries and computes a transform graph. Writers inspect both the trees and the output.
// @evidence contracts/testing.md#independent-expectations The alias targets dep.ts. An unmodified load supplies the reference tables and diagnostic records. A boolean cannot initialize a number. Only the edited module name belongs in rewritten output.
// @evidence contracts/testing.md#distinguishing-cases An import without a binding needs a fresh lookup. An augmentation uses a separate list and checker. A repeated hook leaves the re-export rewritten before visibility preparation.
// @evidence contracts/testing.md#execution-ownership TestIncrementalEmitUsesParsedModuleNames runs in the driver package with an in-memory filesystem and closes each program. No processes or native plugin builds run.
func TestIncrementalEmitUsesParsedModuleNames(t *testing.T) {
  const sideEffect = `import "@/dep";`
  type record struct {
    FileNames                  []string
    FileIdsList                [][]int
    ReferencedMap              [][2]int
    SemanticDiagnosticsPerFile json.RawMessage
    EmitDiagnosticsPerFile     json.RawMessage
    Options                    struct{ NoEmitOnError bool }
  }
  for _, test := range []struct {
    name, source            string
    report, linked, invalid bool
  }{
    {"side effect", sideEffect, false, false, false},
    {"reported", sideEffect, true, false, false},
    {"type error", sideEffect + "\nexport const n: number = false;", false, false, true},
    {"augmentation", `export {}; declare module "@/dep" { interface Item { extra: string } }`, false, false, false},
    {"re-export", `export { value } from "@/dep";`, false, true, false},
  } {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"incremental":true,"tsBuildInfoFile":"dist/state.tsbuildinfo","rootDir":"src","outDir":"dist","declaration":true,"noEmitOnError":true,"noUncheckedSideEffectImports":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"module":"commonjs","target":"es2020","paths":{"@/*":["./src/*"]}},"include":["src"]}`)
    write("src/dep.ts", "export interface Item {}\nexport const value = 1;\n")
    index := write("src/index.ts", test.source+"\n")
    for _, entry := range []string{"raw", "incremental", "transform"} {
      t.Run(test.name+"/"+entry, func(t *testing.T) {
        run := func(rewrite bool) record {
          t.Helper()
          hook := &moduleNameRewrite{}
          options := LoadProgramOptions{}
          if rewrite {
            options.LinkedPlugins = &[]PluginEntry{{Name: "rewrite", Stage: "transform", Plugin: hook}}
          }
          session := openResidentSession(t, root, options)
          defer session.Close()
          p := session.Program()
          if test.report {
            if got := p.Diagnostics(); len(got) != 0 {
              t.Fatalf("unexpected initial diagnostics %v", got)
            }
          }
          if test.linked {
            if err := p.CheckLinkedPlugins(); err != nil {
              t.Fatal(err)
            }
          }
          checkEdit := func() {
            if rewrite && (hook.changed == nil || hook.changed.Text() != "./dep" || hook.changed.Loc != core.UndefinedTextRange()) {
              t.Error("parsed name or range escaped the compiler query")
            }
          }
          outputs := map[string]string{}
          writer := func(name tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
            checkEdit()
            outputs[filepath.Base(string(name))] = text
            return nil
          }
          var got []Diagnostic
          var result *compiler.EmitResult
          var err error
          switch entry {
          case "raw":
            result, got, err = p.EmitAllRaw(writer)
          case "incremental":
            result, got, _, err = p.EmitIncremental(nil, writer)
          case "transform":
            got, err = p.EmitWithPluginTransformer(func(_ *printer.EmitContext, file *ast.SourceFile) *ast.SourceFile {
              checkEdit()
              return file
            }, writer)
          }
          if rewrite && hook.changed == nil {
            t.Fatal("emit did not run the rewrite")
          }
          if rewrite && test.source == sideEffect && containsCode(got, 2882) {
            t.Errorf("emit misdiagnosed parsed module (rewrite=true) TS2882 %v", got)
          }
          validReport := len(got) == 0
          if test.invalid {
            validReport = len(got) == 1 && got[0].Code == 2322 && got[0].Line == 2
          }
          validResult := err == nil
          if entry != "transform" {
            validResult = validResult && result != nil && result.EmitSkipped == test.invalid
          } else if test.invalid {
            failure, ok := err.(*PluginEmitError)
            validResult = ok && failure.Phase == "pre-emit checking" && len(failure.Diagnostics) == 1 && failure.Diagnostics[0].Code == 2322
          }
          if !validReport || !validResult {
            t.Errorf("unexpected emit verdict (rewrite=%v) %v, %v", rewrite, got, err)
          }
          if test.name == "augmentation" {
            if got := p.DiagnosticsForFiles([]*ast.SourceFile{p.SourceFile(index)}); len(got) != 0 {
              t.Errorf("selected check rejected parsed augmentation %v", got)
            }
          }
          graph := NewTransformGraph(p, root)
          if edges := graph.Edges["src/index.ts"]; !slices.Equal(edges, []string{"src/dep.ts"}) {
            t.Errorf("transform graph lost parsed dependency (rewrite=%v) %v", rewrite, edges)
          }
          checkEdit()
          text := outputs["state.tsbuildinfo"]
          delete(outputs, "state.tsbuildinfo")
          if test.invalid {
            if len(outputs) != 0 {
              t.Errorf("error gate wrote %v", outputs)
            }
            if entry == "transform" {
              return record{}
            }
          } else {
            want := `"@/dep"`
            if rewrite {
              want = `"./dep"`
            }
            if len(outputs) != 4 || !strings.Contains(outputs["index.d.ts"], want) || test.name != "augmentation" && !strings.Contains(outputs["index.js"], want) {
              t.Errorf("expected %s in output, got %v", want, outputs)
            }
          }
          var state record
          if err := json.Unmarshal([]byte(text), &state); err != nil || !state.Options.NoEmitOnError {
            t.Fatalf("expected build information with noEmitOnError, got %q, %v", text, err)
          }
          source := slices.Index(state.FileNames, "../src/index.ts") + 1
          target := slices.Index(state.FileNames, "../src/dep.ts") + 1
          if source == 0 || target == 0 || !slices.ContainsFunc(state.ReferencedMap, func(pair [2]int) bool {
            return pair[0] == source && pair[1] > 0 && pair[1] <= len(state.FileIdsList) && slices.Equal(state.FileIdsList[pair[1]-1], []int{target})
          }) {
            t.Errorf("build information lost parsed dependency (rewrite=%v) %s", rewrite, text)
          }
          return state
        }
        plain := run(false)
        if t.Failed() {
          t.FailNow()
        }
        edited := run(true)
        if !reflect.DeepEqual(plain, edited) {
          t.Errorf("module rewrite changed references or stored diagnostics\n%v\n%v", plain, edited)
        }
      })
    }
  }
}
