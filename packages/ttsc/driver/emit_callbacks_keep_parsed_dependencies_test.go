package driver

import (
  "encoding/json"
  "fmt"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/printer"
  "github.com/microsoft/typescript-go/shim/tspath"
)

type emitAliasHook struct{}

func (emitAliasHook) EmitTransform(PluginContext) (PluginTransform, error) {
  return rewriteEmitAlias, nil
}

func rewriteEmitAlias(_ *printer.EmitContext, file *ast.SourceFile) *ast.SourceFile {
  for _, node := range file.Imports() {
    if node.Text() == "@/dep" {
      node.AsStringLiteral().Text = "./dep"
      node.Flags |= ast.NodeFlagsSynthesized
      node.Loc = core.UndefinedTextRange()
    }
  }
  return file
}

// Verifies that an emit callback cannot change a parsed dependency (#3544).
//
//  1. Save build information and prove an unchanged load can reuse it.
//  2. Rewrite an import in a host or linked callback on either side of a report.
//  3. Check output, reports, references and a repeat emit with the saved state.
//  4. Offer the changed program to an unchanged load and inspect the import.
//
// @evidence contracts/testing.md#behavioral-verification Program emits through host and linked transformers, reports diagnostics, constructs a graph and receives actual previous build information.
// @evidence contracts/testing.md#independent-expectations The paths entry names dep.ts. The serialized file IDs must join that edge. The callback only changes output, so an unchanged load must still see the alias.
// @evidence contracts/testing.md#distinguishing-cases A side-effect import forces a lookup without a binding. A clean replay skips both scripts while a mutated program must write both. A selected check cannot use a cached whole report. An existing borrower must also retain the parsed name.
// @evidence contracts/testing.md#execution-ownership TestEmitCallbacksKeepParsedDependencies loads memory projects in the driver package with in-process hooks and writers.
func TestEmitCallbacksKeepParsedDependencies(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"incremental":true,"tsBuildInfoFile":"dist/state.tsbuildinfo","rootDir":"src","outDir":"dist","declaration":true,"noUncheckedSideEffectImports":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"module":"commonjs","target":"es2020","paths":{"@/*":["./src/*"]}},"include":["src"]}`)
  write("src/dep.ts", "export const marker = 1;\n")
  index := write("src/index.ts", "import \"@/dep\";\n")
  outputs := map[string]string{}
  writer := func(name tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
    outputs[filepath.Base(string(name))] = text
    return nil
  }
  cold := openResidentSession(t, root, LoadProgramOptions{})
  _, got, checked, err := cold.Program().EmitIncremental(nil, writer)
  seed := []byte(outputs["state.tsbuildinfo"])
  if err != nil || len(got) != 0 || checked < 2 || !json.Valid(seed) || !strings.Contains(outputs["index.js"], `"@/dep"`) {
    t.Fatalf("initial build failed: %v %v %d %v", got, err, checked, outputs)
  }
  cold.Close()
  clear(outputs)
  clean := openResidentSession(t, root, LoadProgramOptions{})
  _, got, replayed, err := clean.Program().EmitIncremental(seed, writer)
  if err != nil || len(got) != 0 || replayed != 0 || outputs["index.js"] != "" || outputs["dep.js"] != "" {
    t.Fatalf("unchanged load did not reuse previous state: %v %v %d %v", got, err, replayed, outputs)
  }
  clean.Close()

  t.Run("shared", func(t *testing.T) {
    cache := compiler.NewParsedFileCache()
    donor := openResidentSession(t, root, LoadProgramOptions{ParsedFiles: cache})
    defer donor.Close()
    p := donor.Program()
    parsed, checker := p.SourceFile(index), p.Checker
    borrower := openResidentSession(t, root, LoadProgramOptions{LendFrom: p})
    defer borrower.Close()
    if borrower.Program().SourceFile(index) != parsed {
      t.Fatal("unchanged borrower did not share the source")
    }
    for _, emitter := range []*Program{p, borrower.Program()} {
      clear(outputs)
      got, err := emitter.EmitWithPluginTransformer(rewriteEmitAlias, writer)
      if err != nil || len(got) != 0 || !strings.Contains(outputs["index.js"], `"./dep"`) {
        t.Fatalf("shared emit failed: %v %v %v", got, err, outputs)
      }
      if p.SourceFile(index) != parsed || p.Checker != checker || parsed.Imports()[0].Text() != "@/dep" {
        t.Error("second load borrowed rewritten import through shared trees")
      }
    }
  })

  for _, linked := range []bool{false, true} {
    for _, first := range []bool{false, true} {
      t.Run(fmt.Sprintf("linked=%v/reportFirst=%v", linked, first), func(t *testing.T) {
        clear(outputs)
        options := LoadProgramOptions{}
        var transform PluginTransform = rewriteEmitAlias
        if linked {
          options.LinkedPlugins = &[]PluginEntry{{Name: "alias", Stage: "transform", Plugin: emitAliasHook{}}}
          transform = nil
        }
        session := openResidentSession(t, root, options)
        defer session.Close()
        p := session.Program()
        if first {
          if got := p.Diagnostics(); len(got) != 0 {
            t.Fatalf("initial diagnostics %v", got)
          }
        }
        verify := func() {
          t.Helper()
          for _, name := range []string{"index.js", "index.d.ts", "dep.js", "dep.d.ts", "state.tsbuildinfo"} {
            if outputs[name] == "" {
              t.Errorf("missing callback output %s", name)
            }
          }
          for _, name := range []string{"index.js", "index.d.ts"} {
            if !strings.Contains(outputs[name], `"./dep"`) || strings.Contains(outputs[name], "@/dep") {
              t.Errorf("wrong callback spelling in %s: %q", name, outputs[name])
            }
          }
          var state struct {
            FileNames     []string
            FileIdsList   [][]int
            ReferencedMap [][2]int
          }
          if err := json.Unmarshal([]byte(outputs["state.tsbuildinfo"]), &state); err != nil {
            t.Errorf("invalid build information: %v", err)
            return
          }
          source := slices.Index(state.FileNames, "../src/index.ts") + 1
          target := slices.Index(state.FileNames, "../src/dep.ts") + 1
          if source == 0 || target == 0 || !slices.ContainsFunc(state.ReferencedMap, func(pair [2]int) bool {
            return pair[0] == source && pair[1] > 0 && pair[1] <= len(state.FileIdsList) && slices.Equal(state.FileIdsList[pair[1]-1], []int{target})
          }) {
            t.Errorf("callback build information lost parsed dependency: %+v", state)
          }
        }
        if got, err := p.EmitWithPluginTransformer(transform, writer); err != nil || len(got) != 0 {
          t.Errorf("callback emit failed: %v %v", got, err)
        }
        verify()
        if edges := NewTransformGraph(p, root).Edges["src/index.ts"]; !slices.Equal(edges, []string{"src/dep.ts"}) {
          t.Errorf("callback graph lost parsed dependency: %v", edges)
        }
        if got := p.Diagnostics(); len(got) != 0 {
          t.Errorf("report after callback: %v", got)
        }
        if got := p.DiagnosticsForFiles([]*ast.SourceFile{p.SourceFile(index)}); len(got) != 0 {
          t.Errorf("selected report after callback: %v", got)
        }
        if got := p.SourceFile(index).Imports()[0].Text(); got != "./dep" {
          t.Errorf("compiler left %q on transformed tree", got)
        }
        next := openResidentSession(t, root, LoadProgramOptions{LendFrom: p})
        defer next.Close()
        if got := next.Program().SourceFile(index).Imports()[0].Text(); got != "@/dep" {
          t.Errorf("second load borrowed rewritten import %q", got)
        }
        if p.CanLend() {
          t.Error("callback program offered edited sources")
        }
        clear(outputs)
        _, got, count, err := p.EmitIncremental(seed, writer)
        if err != nil || len(got) != 0 || count != checked {
          t.Errorf("callback incremental emit with previous state: %v %v checked=%d, want %d", got, err, count, checked)
        }
        verify()
      })
    }
  }
}
