package driver_test

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// exportEditPlugin changes the statements of every project source in place.
type exportEditPlugin func(file *shimast.SourceFile)

func (edit exportEditPlugin) ApplyProgram(program *driver.Program, _ driver.PluginContext) error {
  for _, file := range program.SourceFiles() {
    edit(file)
  }
  return nil
}

// exportProjectionPlugin also states that its effect is a source projection.
type exportProjectionPlugin struct{ exportEditPlugin }

func (exportProjectionPlugin) CheckProgram(*driver.Program, driver.PluginContext) error { return nil }

func (exportProjectionPlugin) SourceTransform(driver.PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  panic("an emit must apply the plugin")
}

// TestDriverEmitJudgesExportsAsThePluginsLeftThem verifies that a declaration
// file carries what its exports name after the plugins ran, and that a
// re-export whose specifier a plugin rewrote still emits.
//
// The compiler marks the declarations a file's exports name once per file. The
// re-exports must be marked before a plugin rewrites their specifiers
// (samchon/ttsc#2457), and every other export after it, or a file with both
// loses the declaration of an export that another plugin added.
//
//  1. Link a plugin that rewrites aliases with one that adds an export of a
//     local interface and removes another: the first as a projection and as an
//     unknown mutation, in both orders.
//  2. Report, then emit declarations under noEmitOnError.
//  3. Require no finding, every output, the rewritten specifiers, the two
//     exported interfaces and not the one that is no longer exported.
//
// @evidence contracts/testing.md#behavioral-verification Loads a real project with linked plugins, asks for its report as a host does and reads the declaration text the emit hands over.
// @evidence contracts/testing.md#independent-expectations The exports the plugins leave determine which interfaces a declaration file needs; no emitted baseline is recorded.
// @evidence contracts/testing.md#distinguishing-cases An added, a kept and a removed export stand beside a re-export in one file, and an ambient module holds a re-export and a local export of its own.
// @evidence contracts/testing.md#execution-ownership Go test/driver calls the compiler library in process over a temporary project and writes no output.
func TestDriverEmitJudgesExportsAsThePluginsLeftThem(t *testing.T) {
  var rewrite exportEditPlugin = func(file *shimast.SourceFile) {
    for _, statements := range [][]*shimast.Node{file.Statements.Nodes, ambientStatements(file)} {
      for _, statement := range statements {
        if statement.Kind == shimast.KindExportDeclaration && statement.ModuleSpecifier() != nil {
          specifier := statement.ModuleSpecifier()
          specifier.AsStringLiteral().Text = strings.Replace(specifier.Text(), "@/", "./", 1)
          specifier.Flags |= shimast.NodeFlagsSynthesized
          specifier.Loc = shimcore.UndefinedTextRange()
        }
      }
    }
  }
  var export exportEditPlugin = func(file *shimast.SourceFile) {
    if filepath.Base(string(file.FileName())) != "index.ts" {
      return
    }
    file.Statements.Nodes = slices.DeleteFunc(slices.Clone(file.Statements.Nodes), func(statement *shimast.Node) bool {
      return statement.Kind == shimast.KindExportDeclaration && statement.ModuleSpecifier() == nil &&
        statement.AsExportDeclaration().ExportClause.AsNamedExports().Elements.Nodes[0].Name().Text() == "Dropped"
    })
    factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
    name := factory.NewIdentifier("Added")
    specifier := factory.NewExportSpecifier(false, nil, name)
    clause := factory.NewNamedExports(factory.NewNodeList([]*shimast.Node{specifier}))
    declaration := factory.NewExportDeclaration(nil, true, clause, nil, nil)
    name.Parent, specifier.Parent, clause.Parent, declaration.Parent = specifier, clause, declaration, file.AsNode()
    file.Statements.Nodes = append(file.Statements.Nodes, declaration)
  }

  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"strict":true,"module":"commonjs","target":"es2020","outDir":"dist","declaration":true,"noEmitOnError":true,"paths":{"@/*":["./*"]}},"files":["index.ts","ambient.ts","dep.ts"]}`)
  writeProjectFile(t, root, "dep.ts", "export const value = 1;\n")
  writeProjectFile(t, root, "index.ts", "export { value } from \"@/dep\";\ninterface Added { one: number }\ninterface Kept { two: number }\ninterface Dropped { three: number }\nexport { Kept };\nexport { Dropped };\n")
  writeProjectFile(t, root, "ambient.ts", "declare module \"ambient\" {\n  export { value } from \"@/dep\";\n  interface Inner { four: number }\n  export { Inner };\n}\n")

  for _, test := range []struct {
    name    string
    plugins []any
  }{
    {"projection first", []any{exportProjectionPlugin{rewrite}, export}},
    {"projection last", []any{export, exportProjectionPlugin{rewrite}}},
    {"mutation first", []any{rewrite, export}},
    {"mutation last", []any{export, rewrite}},
  } {
    prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{LinkedPlugins: linkedPlugins(test.plugins...)})
    if err != nil || len(diags) != 0 {
      t.Fatalf("%s: load: %v %#v", test.name, err, diags)
    }
    if found := prog.Diagnostics(); len(found) != 0 {
      t.Errorf("%s: the project is not clean: %v", test.name, found)
    }
    outputs := map[string]string{}
    _, found, err := prog.EmitAll(nil, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      outputs[filepath.Base(string(file))] = text
      return nil
    })
    if err != nil || len(found) != 0 || len(outputs) != 6 {
      t.Errorf("%s: %d outputs, findings %v, error %v", test.name, len(outputs), found, err)
    }
    for file, wants := range map[string]map[string]bool{
      "index.d.ts":   {`"./dep"`: true, "interface Added": true, "interface Kept": true, "Dropped": false},
      "ambient.d.ts": {`"./dep"`: true, "interface Inner": true},
    } {
      for text, want := range wants {
        if strings.Contains(outputs[file], text) != want {
          t.Errorf("%s: %s contains %q: %v, want %v\n%s", test.name, file, text, !want, want, outputs[file])
        }
      }
    }
    if err := prog.Close(); err != nil {
      t.Fatal(err)
    }
  }
}

// ambientStatements returns the statements of a file's first ambient module.
func ambientStatements(file *shimast.SourceFile) []*shimast.Node {
  for _, statement := range file.Statements.Nodes {
    if statement.Kind == shimast.KindModuleDeclaration {
      return statement.Body().Statements()
    }
  }
  return nil
}
