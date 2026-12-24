package driver_test

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitPluginGeneratedMembersKeepDeclarations Verifies generated member accesses preserve
// declaration output and original enum inlining without checker errors.
//
// Independent factories do not mark generated nodes as synthesized. Neither
// those nodes nor generated nodes with copied source ranges belong to the
// original checker. Genuine original mappings must still inline const enums.
//
//  1. Load one valid source for each factory and access, with declarations, maps
//     and noEmitOnError.
//  2. Inject into each a bound arrow with its property or element access.
//  3. Emit twice and check complete output, clean diagnostics and enum inlining.
//
// @evidence contracts/testing.md#behavioral-verification Runs six factory/access combinations twice through actual plugin emission, checking required JS/maps/declarations, generated members, original const enum resolution and clean diagnostics before and after.
// @evidence contracts/testing.md#independent-expectations Authored answer:number declaration, explicit enum constants seven/eleven and literal input.value/input[value] structures independently define expectations.
// @evidence contracts/testing.md#distinguishing-cases Emit/standalone/copied-range factories and property/element members distinguish generated checker admission; repeat emits detect contamination while original-linked enum accesses remain a positive checker control.
// @evidence contracts/testing.md#execution-ownership The driver unit owns one Program over a private project and runs the actual compiler/transformer in process, with fresh output maps and deferred close rather than any product binary.
func TestEmitPluginGeneratedMembersKeepDeclarations(t *testing.T) {
  type generated struct {
    factory string
    element bool
  }
  root := t.TempDir()
  cases := map[string]generated{}
  files := []string{`"other.ts"`}
  for _, factory := range []string{"emit", "standalone", "copied-range"} {
    for _, element := range []bool{false, true} {
      name := fmt.Sprintf("case%d", len(cases))
      cases[name] = generated{factory: factory, element: element}
      files = append(files, fmt.Sprintf("%q", name+".ts"))
      writeProjectFile(t, root, name+".ts", "const enum E { A = 7, B = 11 }\nexport const answer: number = 0;\nexport const constant = E.A + E[\"B\"];\n")
    }
  }
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"module":"commonjs","target":"es2020","outDir":"lib","strict":true,"declaration":true,"declarationMap":true,"sourceMap":true,"noEmitOnError":true},"files":[`+strings.Join(files, ",")+`]}`)
  writeProjectFile(t, root, "other.ts", "export interface Other { value: string; }\n")
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", err, diagnostics)
  }
  defer program.Close()
  if diagnostics := program.Diagnostics(); len(diagnostics) != 0 {
    t.Fatalf("source diagnostics: %v", diagnostics)
  }
  transform := func(ec *shimprinter.EmitContext, source *shimast.SourceFile) *shimast.SourceFile {
    row, ok := cases[strings.TrimSuffix(filepath.Base(string(source.FileName())), ".ts")]
    if !ok {
      return source
    }
    var visitor *shimast.NodeVisitor
    visitor = ec.NewNodeVisitor(func(node *shimast.Node) *shimast.Node {
      if node.Kind == shimast.KindPropertyAccessExpression && node.Expression().Text() == "E" {
        // A rebuilt original is a valid checker input through ParseNode.
        rebuilt := ec.Factory.NewPropertyAccessExpression(node.Expression(), nil, node.Name(), shimast.NodeFlagsNone)
        ec.SetOriginal(rebuilt, node)
        return rebuilt
      }
      if node.Kind != shimast.KindNumericLiteral || node.Text() != "0" {
        return visitor.VisitEachChild(node)
      }
      f := ec.Factory
      memberFactory := &f.NodeFactory
      if row.factory != "emit" {
        memberFactory = shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
      }
      var access *shimast.Node
      if row.element {
        access = memberFactory.NewElementAccessExpression(f.NewIdentifier("input"), nil, memberFactory.NewStringLiteral("value", 0), shimast.NodeFlagsNone)
      } else {
        access = memberFactory.NewPropertyAccessExpression(f.NewIdentifier("input"), nil, memberFactory.NewIdentifier("value"), shimast.NodeFlagsNone)
      }
      if row.factory == "copied-range" {
        access.Loc = node.Loc
      }
      parameter := f.NewParameterDeclaration(nil, nil, f.NewIdentifier("input"), nil, nil, nil)
      arrow := f.NewArrowFunction(nil, nil, f.NewNodeList([]*shimast.Node{parameter}), nil, nil, f.NewToken(shimast.KindEqualsGreaterThanToken), access)
      argument := f.NewObjectLiteralExpression(f.NewNodeList([]*shimast.Node{
        f.NewPropertyAssignment(nil, f.NewIdentifier("value"), nil, nil, f.NewNumericLiteral("123", 0)),
      }), false)
      return f.NewCallExpression(f.NewParenthesizedExpression(arrow), nil, nil, f.NewNodeList([]*shimast.Node{argument}), shimast.NodeFlagsNone)
    })
    return visitor.VisitSourceFile(source)
  }
  for iteration := 0; iteration < 2; iteration++ {
    outputs := map[string]string{}
    diagnostics, err := program.EmitWithPluginTransformer(transform, func(name shimtspath.RootedFilePath, source string, _ *shimcompiler.WriteFileData) error {
      outputs[filepath.Base(string(name))] = source
      return nil
    })
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("emit %d: %v %v", iteration, err, diagnostics)
    }
    for _, file := range []string{"other.d.ts", "other.d.ts.map"} {
      if outputs[file] == "" {
        t.Errorf("emit %d: missing %s", iteration, file)
      }
    }
    for name, row := range cases {
      label := fmt.Sprintf("emit %d, %+v", iteration, row)
      for _, suffix := range []string{".js", ".js.map", ".d.ts", ".d.ts.map"} {
        if outputs[name+suffix] == "" {
          t.Errorf("%s: missing %s", label, suffix)
        }
      }
      js := outputs[name+".js"]
      if !strings.Contains(outputs[name+".d.ts"], "answer: number") || !strings.Contains(js, "7 /* E.A */ + 11 /* E[\"B\"] */") {
        t.Errorf("%s: declarations or original enum resolution changed: %s\n%s", label, outputs[name+".d.ts"], js)
      }
      member := "input.value"
      if row.element {
        member = "input[\"value\"]"
      }
      if !strings.Contains(js, "input => "+member) {
        t.Errorf("%s: generated member lost: %s", label, js)
      }
    }
    if diagnostics := program.Diagnostics(); len(diagnostics) != 0 {
      t.Fatalf("checker contaminated after emit: %v", diagnostics)
    }
  }
}
