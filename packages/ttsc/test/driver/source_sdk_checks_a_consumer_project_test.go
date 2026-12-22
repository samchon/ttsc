package driver_test

import (
  "context"
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/cachedvfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestSourceSDKChecksAConsumerProject verifies that a source plugin can load
// and question a project through the public shims alone.
//
// Plugins outside of this repository compile against these names. A shim that
// still compiles but answers from another graph would give them wrong types
// without an error.
//
//  1. Create a Program from a config that names three sources and leaves out a
//     fourth.
//  2. Ask every diagnostic of it. Two of the sources import a namespace only
//     for a citation, once as an inline link and once as prose.
//  3. Resolve the type arguments of two calls, and the properties of each
//     interface, once from its members and once from the checker.
//
// @evidence contracts/testing.md#behavioral-verification The host, config parser, Program, diagnostics and checker of the shims run over one real project, and their answers are read.
// @evidence contracts/testing.md#independent-expectations The authored interfaces give the names and order of the properties, the authored calls the types, and TypeScript counts an inline link as a use of an import but not a word in prose.
// @evidence contracts/testing.md#distinguishing-cases A method, an inherited property and an empty interface separate the two property lists; the two citations differ by their braces alone; the excluded source has the base name of an included one.
// @evidence contracts/testing.md#execution-ownership This Go unit creates one Program in process over a temporary project and releases its checker. It builds no plugin.
func TestSourceSDKChecksAConsumerProject(t *testing.T) {
  const source = `export interface User { id: number; email: string; name: string; }
export interface Product { sku: string; price: number; }
export interface Empty {}
export interface WithMethod { value: string; run(): void; }
export interface Base { id: number; }
export interface Derived extends Base { title: string; }
export const user: string = __typeText<User>();
export const list: string = __typeText<string[]>();
`
  view := func(citation string) string {
    return "import type * as contracts from \"./main.js\";\n\n/** @evidence " + citation + " Renders the documented user. */\nexport const view = (): void => {};\n"
  }
  root := t.TempDir()
  for name, text := range map[string]string{
    "tsconfig.json":      `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"target":"ES2022","module":"commonjs","strict":true,"noUnusedLocals":true},"files":["src/main.ts","src/linked.ts","src/prose.ts","src/functions.d.ts"]}`,
    "src/main.ts":        source,
    "src/linked.ts":      view("{@link contracts.User}"),
    "src/prose.ts":       view("contracts.User"),
    "src/functions.d.ts": "declare function __typeText<T>(): string;\n",
    "excluded/main.ts":   "export const excluded = 1;\n",
  } {
    writeProjectFile(t, root, name, text)
  }
  ctx := context.Background()
  fs := bundled.WrapFS(cachedvfs.From(osvfs.FS()))
  host := shimcompiler.NewHost(tspath.RootedDirectoryPath(root), fs, tspath.RootedDirectoryPath(bundled.LibPath()))
  parsed, _ := tsoptions.GetParsedCommandLineOfConfigFile(tspath.RootedFilePathFromAbsolute(filepath.Join(root, "tsconfig.json")), &core.CompilerOptions{}, nil, tsoptions.NewParseConfigHost(fs, tspath.RootedDirectoryPath(root)), nil)
  if parsed == nil || len(parsed.Errors) != 0 {
    t.Fatalf("parse: %+v", parsed)
  }
  program, err := shimcompiler.NewProgram(ctx, shimcompiler.ProgramOptions{Config: parsed, SingleThreaded: core.TSTrue, Host: host, UseSourceOfProjectReference: true})
  if err != nil || program == nil {
    t.Fatalf("create: %v %v", program, err)
  }

  diagnostics := slices.Concat(program.GetConfigFileParsingDiagnostics(), program.GetSyntacticDiagnostics(ctx, nil), program.GetGlobalDiagnostics(ctx), program.GetSemanticDiagnostics(ctx, nil))
  if len(diagnostics) != 1 || diagnostics[0].Code() != 6133 || diagnostics[0].File() == nil || filepath.Base(string(diagnostics[0].File().FileName())) != "prose.ts" {
    t.Errorf("only the import of prose.ts is unused, but the Program reports %v", diagnostics)
  }

  var main *shimast.SourceFile
  for _, file := range program.SourceFiles() {
    switch filepath.ToSlash(string(file.FileName())) {
    case filepath.ToSlash(filepath.Join(root, "src", "main.ts")):
      main = file
    case filepath.ToSlash(filepath.Join(root, "excluded", "main.ts")):
      t.Error("the Program holds a source its config leaves out")
    }
  }
  if main == nil || main.Text() != source {
    t.Fatal("the Program lacks the authored src/main.ts")
  }
  checker, release := program.GetTypeChecker(ctx)
  if checker == nil {
    t.Fatal("the Program has no checker")
  }
  defer release()

  properties := map[string][2][]string{
    "User":       {{"id", "email", "name"}, {"id", "email", "name"}},
    "Product":    {{"sku", "price"}, {"sku", "price"}},
    "Empty":      {},
    "WithMethod": {{"value"}, {"value", "run"}},
    "Base":       {{"id"}, {"id"}},
    "Derived":    {{"title"}, {"id", "title"}},
  }
  types := map[string]string{"user": "User", "list": "string[]"}
  var walk func(node *shimast.Node) bool
  walk = func(node *shimast.Node) bool {
    switch node.Kind {
    case shimast.KindInterfaceDeclaration:
      declaration := node.AsInterfaceDeclaration()
      name := declaration.Name().Text()
      var written, resolved []string
      for _, member := range declaration.Members.Nodes {
        if member.Kind == shimast.KindPropertySignature {
          written = append(written, member.AsPropertySignatureDeclaration().Name().Text())
        }
      }
      typ := checker.GetTypeAtLocation(declaration.Name())
      if typ == nil {
        t.Fatalf("%s has no type", name)
      }
      for _, property := range shimchecker.Checker_getPropertiesOfType(checker, typ) {
        resolved = append(resolved, shimast.SymbolNameOf(property))
      }
      want := properties[name]
      if name == "Derived" {
        // The checker promises no order between own and inherited ones.
        slices.Sort(resolved)
      }
      if !slices.Equal(written, want[0]) || !slices.Equal(resolved, want[1]) {
        t.Errorf("%s declares %v and has %v, want %v", name, written, resolved, want)
      }
      delete(properties, name)
    case shimast.KindVariableDeclaration:
      declaration := node.AsVariableDeclaration()
      name := declaration.Name().Text()
      arguments := declaration.Initializer.AsCallExpression().TypeArguments
      if arguments == nil || len(arguments.Nodes) != 1 {
        t.Fatalf("%s has the type arguments %v", name, arguments)
      }
      typ := checker.GetTypeAtLocation(arguments.Nodes[0])
      if typ == nil || checker.TypeToString(typ) != types[name] {
        t.Errorf("%s asks for %v, want %s", name, typ, types[name])
      }
      delete(types, name)
    }
    return node.ForEachChild(walk)
  }
  walk(main.AsNode())
  if len(properties) != 0 || len(types) != 0 {
    t.Errorf("the walk missed %v and %v", properties, types)
  }
}
