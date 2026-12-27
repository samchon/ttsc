package driver

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/printer"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// queryingHook asks the loaded checker about one node of index.ts.
type queryingHook struct {
  ask func(*Program, *ast.SourceFile)
}

func (hook queryingHook) ApplyProgram(p *Program, _ PluginContext) error {
  for _, file := range p.SourceFiles() {
    if filepath.Base(string(file.FileName())) == "index.ts" {
      hook.ask(p, file)
    }
  }
  return nil
}

// Verifies that an error raised by a plugin's own checker query closes
// noEmitOnError in every emit lane (#3554).
//
// The report of the authored sources cannot contain it, and the checker raises
// an equal error only once. A suppressed error of an authored node is none.
//
//  1. Ask about a generated name in a linked hook and in an emit callback.
//  2. Emit twice through each lane, with and without build information. Require
//     TS2304 and no output both times. A single emit of another file succeeds.
//  3. Ask about a name under @ts-ignore before any report. Require the output.
//
// @evidence contracts/testing.md#behavioral-verification Linked hooks and callbacks query the loaded checker. The public emit methods return the findings and the writes.
// @evidence contracts/testing.md#independent-expectations No declaration names generatedInput, so TS2304 is the only error. The directive hides the same code at the authored name.
// @evidence contracts/testing.md#distinguishing-cases Each lane has its own gate. The second emit fails if a repeated query must raise the error again. The suppressed query fails if directives are ignored.
// @evidence contracts/testing.md#execution-ownership The sessions, projects and outputs live in memory and end with each case.
func TestPluginQueriesCloseTheEmitGate(t *testing.T) {
  generated := func(p *Program, file *ast.SourceFile) {
    factory := ast.NewNodeFactory(ast.NodeFactoryHooks{})
    member := factory.NewPropertyAccessExpression(factory.NewIdentifier("generatedInput"), nil, factory.NewIdentifier("value"), ast.NodeFlagsNone)
    member.Parent = file.AsNode()
    ast.SetParentInChildrenUnset(member)
    p.Checker.GetConstantValue(member)
  }
  suppressed := func(p *Program, file *ast.SourceFile) {
    statement := file.Statements.Nodes[0].AsVariableStatement()
    p.Checker.GetTypeAtLocation(statement.DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0].Initializer())
  }
  for _, build := range []bool{false, true} {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", fmt.Sprintf(`{"compilerOptions":{"incremental":%v,"noEmitOnError":true,"strict":true,"declaration":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"module":"commonjs","target":"es2020","rootDir":"src","outDir":"dist"},"include":["src"]}`, build))
    write("src/other.ts", "export const other = 1;\n")
    write("src/index.ts", "// @ts-ignore\nexport const value: number = missingInput;\n")
    for _, lane := range []string{"raw", "all", "file", "callback", "incremental", "asking callback", "suppressed"} {
      t.Run(fmt.Sprintf("build=%v/%s", build, lane), func(t *testing.T) {
        var options LoadProgramOptions
        switch lane {
        case "asking callback":
        case "suppressed":
          options.LinkedPlugins = &[]PluginEntry{{Name: "ask", Stage: "transform", Plugin: queryingHook{suppressed}}}
        default:
          options.LinkedPlugins = &[]PluginEntry{{Name: "ask", Stage: "transform", Plugin: queryingHook{generated}}}
        }
        session := openResidentSession(t, root, options)
        defer session.Close()
        p := session.Program()
        if lane == "suppressed" {
          if err := p.ApplyLinkedPlugins(); err != nil {
            t.Fatal(err)
          }
        }
        var outputs []string
        writer := func(name tspath.RootedFilePath, _ string, _ *compiler.WriteFileData) error {
          outputs = append(outputs, filepath.Base(string(name)))
          return nil
        }
        for round := range 2 {
          outputs = nil
          var got []Diagnostic
          var err error
          switch lane {
          case "raw", "suppressed":
            _, got, err = p.EmitAllRaw(writer)
          case "all":
            _, got, err = p.EmitAll(nil, writer)
          case "file":
            _, got, err = p.EmitFile(nil, p.SourceFile(filepath.Join(root, "src/other.ts")), writer)
            if err != nil || len(got) != 0 || !strings.Contains(strings.Join(outputs, " "), "other.js") {
              t.Errorf("round %d: another file answered %v, %v with %v", round, got, err, outputs)
            }
            outputs = nil
            _, got, err = p.EmitFile(nil, p.SourceFile(filepath.Join(root, "src/index.ts")), writer)
          case "incremental":
            _, got, _, err = p.EmitIncremental(nil, writer)
          default:
            got, err = p.EmitWithPluginTransformer(func(_ *printer.EmitContext, file *ast.SourceFile) *ast.SourceFile {
              if lane == "asking callback" && filepath.Base(string(file.FileName())) == "index.ts" {
                generated(p, file)
              }
              return file
            }, writer)
          }
          if lane == "suppressed" {
            if err != nil || len(got) != 0 || !strings.Contains(strings.Join(outputs, " "), "index.js") {
              t.Errorf("round %d: a suppressed query answered %v, %v with %v", round, got, err, outputs)
            }
            continue
          }
          if len(got) != 1 || got[0].Code != 2304 || (err != nil) != strings.Contains(lane, "callback") {
            t.Errorf("round %d answered %v, %v, want TS2304", round, got, err)
          }
          if len(outputs) != 0 {
            t.Errorf("round %d wrote %v past the plugin's error", round, outputs)
          }
        }
      })
    }
  }
}
