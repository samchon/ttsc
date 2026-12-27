package driver

import (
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

// insertedExport rewrites the alias of one source, removes its only use and
// exports a local interface. The binder never sees that export.
type insertedExport struct{ edited map[*ast.SourceFile]bool }

func (hook insertedExport) ApplyProgram(p *Program, _ PluginContext) error {
  for _, file := range p.SourceFiles() {
    if filepath.Base(string(file.FileName())) != "index.ts" || hook.edited[file] {
      continue
    }
    hook.edited[file] = true
    rewriteEmitAlias(nil, file)
    file.Statements.Nodes = slices.DeleteFunc(slices.Clone(file.Statements.Nodes), func(node *ast.Node) bool {
      return node.Kind == ast.KindExpressionStatement
    })
    factory := ast.NewNodeFactory(ast.NodeFactoryHooks{})
    name := factory.NewIdentifier("Added")
    specifier := factory.NewExportSpecifier(false, nil, name)
    clause := factory.NewNamedExports(factory.NewNodeList([]*ast.Node{specifier}))
    declaration := factory.NewExportDeclaration(nil, true, clause, nil, nil)
    name.Parent, specifier.Parent, clause.Parent, declaration.Parent = specifier, clause, declaration, file.AsNode()
    declaration.Loc = core.UndefinedTextRange()
    file.Statements.Nodes = append(file.Statements.Nodes, declaration)
  }
  return nil
}

// Verifies that a declaration inserted by a plugin fails no check and that
// every emit writes what the plugin left (#3554).
//
// The binder gives an inserted export no symbol. A new checker over the edited
// trees dereferenced that symbol, and it no longer knew the use that keeps an
// import.
//
//  1. Rewrite an alias, remove its only use and export a local interface.
//  2. Report first, emit first or run the linked check first. Do so with and
//     without noEmitOnError, build information and a missing global elsewhere.
//  3. Repeat every emit lane and both reports on one Program.
//  4. Require the edited outputs and the findings of the authored text.
//
// @evidence contracts/testing.md#behavioral-verification The linked hook edits real compiler trees. All public emit lanes and both report scopes then use the same Program.
// @evidence contracts/testing.md#independent-expectations The hook leaves one export and no use of the import. The authored text has no error except the global that ES2015 lacks for a using declaration.
// @evidence contracts/testing.md#distinguishing-cases A panic, a lost import, a lost interface and a hidden or spread global have separate symptoms. The linked check runs the hook before any report.
// @evidence contracts/testing.md#execution-ownership The session, the outputs and the project live in memory and end with each case.
func TestInsertedDeclarationsSurviveEveryCheck(t *testing.T) {
  type settings struct{ guarded, build, late bool }
  for _, setting := range []settings{{false, false, false}, {false, true, false}, {true, false, false}, {true, true, false}, {true, false, true}, {true, true, true}} {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", fmt.Sprintf(`{"compilerOptions":{"incremental":%v,"noEmitOnError":%v,"strict":true,"declaration":true,"types":[],"lib":["es2015"],"skipDefaultLibCheck":true,"module":"commonjs","target":"es2020","rootDir":"src","outDir":"dist","paths":{"@/*":["./src/*"]}},"include":["src"]}`, setting.build, setting.guarded))
    write("src/dep.ts", "export const trace = (): void => {};\n")
    index := write("src/index.ts", "import { trace } from \"@/dep\";\ninterface Added { one: number }\ntrace();\nexport const kept = 1;\n")
    if setting.late {
      write("src/late.ts", "export function run(): void { using held = null; }\n")
    }
    for _, first := range []string{"report", "emit", "linked check"} {
      t.Run(fmt.Sprintf("%+v/%s", setting, first), func(t *testing.T) {
        plugins := []PluginEntry{{Name: "insert", Stage: "transform", Plugin: insertedExport{map[*ast.SourceFile]bool{}}}}
        session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &plugins})
        defer session.Close()
        p := session.Program()
        codes := func(got []Diagnostic) (list []int32) {
          for _, diagnostic := range got {
            list = append(list, diagnostic.Code)
          }
          return list
        }
        var project []int32
        if setting.late {
          project = []int32{2318}
        }
        switch first {
        case "report":
          if got := p.Diagnostics(); !slices.Equal(codes(got), project) {
            t.Fatalf("first report: %v", got)
          }
        case "linked check":
          if err := p.CheckLinkedPlugins(); err != nil {
            t.Fatal(err)
          }
        }
        outputs := map[string]string{}
        writer := func(name tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
          outputs[filepath.Base(string(name))] = text
          return nil
        }
        verify := func(lane string, got []Diagnostic, err error, whole bool) {
          t.Helper()
          var want []int32
          if whole {
            want = project
          }
          if !slices.Equal(codes(got), want) || (err != nil) != (lane == "callback" && len(want) != 0) {
            t.Errorf("%s reported %v, %v, want %v", lane, got, err, want)
          }
          if len(want) != 0 {
            for name := range outputs {
              if !strings.HasSuffix(name, ".tsbuildinfo") {
                t.Errorf("%s wrote %s past an error", lane, name)
              }
            }
            return
          }
          if text := outputs["index.js"]; !strings.Contains(text, `require("./dep")`) || strings.Contains(text, "trace") {
            t.Errorf("%s lost the edited import: %q", lane, text)
          }
          if text := outputs["index.d.ts"]; !strings.Contains(text, "interface Added") || !strings.Contains(text, "kept") {
            t.Errorf("%s lost the inserted export: %q", lane, text)
          }
        }
        for range 2 {
          for _, lane := range []string{"raw", "all", "file", "callback", "incremental"} {
            clear(outputs)
            var got []Diagnostic
            var err error
            switch lane {
            case "raw":
              _, got, err = p.EmitAllRaw(writer)
            case "all":
              _, got, err = p.EmitAll(nil, writer)
            case "file":
              _, got, err = p.EmitFile(nil, p.SourceFile(index), writer)
            case "callback":
              got, err = p.EmitWithPluginTransformer(func(_ *printer.EmitContext, file *ast.SourceFile) *ast.SourceFile { return file }, writer)
            case "incremental":
              _, got, _, err = p.EmitIncremental(nil, writer)
            }
            verify(lane, got, err, lane != "file")
          }
          if got := p.DiagnosticsForFiles([]*ast.SourceFile{p.SourceFile(index)}); len(got) != 0 {
            t.Errorf("selected report: %v", got)
          }
          if got := p.Diagnostics(); !slices.Equal(codes(got), project) {
            t.Errorf("whole report: %v", got)
          }
          if name := p.SourceFile(index).Imports()[0].Text(); name != "./dep" {
            t.Errorf("a check left %q on the edited tree", name)
          }
        }
      })
    }
  }
}
