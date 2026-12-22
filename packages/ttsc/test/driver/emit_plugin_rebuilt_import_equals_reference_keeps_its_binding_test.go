package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitWithPluginTransformerRebuiltImportEqualsReferenceKeepsItsBinding Verifies a rebuilt
// import-equals reference retains its external-module binding.
//
// Elision reaches this node through shouldEmitImportEqualsDeclaration rather
// than the clause path the sibling tests take. That predicate is a disjunction,
// and this authored TypeScript external module short-circuits the second arm
// before its top-level entity-name predicate runs. The first arm is the
// alias-declaration admission path, whose referenced-alias query operates on
// the parse-tree declaration. This case observes that admission through the
// retained dependency binding and rebuilt reference; it does not certify every
// checker fallback or every import-equals declaration.
//
//  1. `index.ts` binds `./dep` with `import dep = require("./dep")` and reads
//     `dep.foo`.
//  2. A plugin rebuilds that reference from a fresh ec.Factory identifier,
//     SetOriginal-linked back to the parse-tree one.
//  3. Assert the emitted file still declares the require binding and still
//     reads `foo` through it.
//
// @evidence contracts/testing.md#behavioral-verification Runs the actual original-linked import-equals rebuild, requires it occurred and checks retained dep.foo plus its literal require binding.
// @evidence contracts/testing.md#independent-expectations Authored dep identifier, foo member and ./dep module independently establish the required import-equals binding and reference.
// @evidence contracts/testing.md#distinguishing-cases ImportEqualsDeclaration admission differs from import clauses; observed reconstruction prevents the original plain output from certifying the transformation.
// @evidence contracts/testing.md#execution-ownership The owning Go driver unit runs its actual in-process visitor/compiler, captures output and closes its Program without native host or runtime execution.
func TestEmitWithPluginTransformerRebuiltImportEqualsReferenceKeepsItsBinding(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": { "lib":["es5"],"skipDefaultLibCheck":true, "module": "commonjs", "target": "es2020", "outDir": "bin", "strict": true },
  "files": ["dep.ts", "index.ts"]
}
`)
  writeProjectFile(t, root, "dep.ts", "export const foo: number = 1;\n")
  writeProjectFile(t, root, "index.ts", "import dep = require(\"./dep\");\nexport const a = dep.foo;\n")

  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  defer prog.Close()

  rebuilt := false
  transform := func(ec *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
    var visitor *shimast.NodeVisitor
    visit := func(node *shimast.Node) *shimast.Node {
      if node == nil {
        return node
      }
      if node.Kind == shimast.KindIdentifier && node.Text() == "dep" &&
        node.Parent != nil && node.Parent.Kind == shimast.KindPropertyAccessExpression {
        rebuilt = true
        syn := ec.Factory.NewIdentifier("dep")
        ec.SetOriginal(syn, node)
        return syn
      }
      return visitor.VisitEachChild(node)
    }
    visitor = ec.NewNodeVisitor(visit)
    return visitor.VisitSourceFile(sf)
  }

  emitted := map[string]string{}
  if _, err := prog.EmitWithPluginTransformer(transform, func(fileName shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    emitted[filepath.Base(string(fileName))] = text
    return nil
  }); err != nil {
    t.Fatal(err)
  }
  if !rebuilt {
    t.Fatal("plugin never rebuilt the authored reference")
  }
  js := emitted["index.js"]
  t.Logf("index.js:\n%s", js)

  if !strings.Contains(js, "dep.foo") {
    t.Fatalf("rebuilt import-equals reference did not survive as dep.foo:\n%s", js)
  }
  if !strings.Contains(js, `const dep = require("./dep")`) {
    t.Fatalf("import-equals binding was elided while the emitted file still reads dep.foo, so the module throws ReferenceError:\n%s", js)
  }
}
