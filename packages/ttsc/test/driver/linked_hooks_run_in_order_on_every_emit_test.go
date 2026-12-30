package driver_test

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLinkedHooksRunInOrderOnEveryEmit verifies that every plugin emit runs the
// linked hooks: the program hooks before it, and the emit hooks after the
// transforms of the host, in the order of their entries.
//
// A host does not know which packages ttsc compiled into it. It passes its own
// transform and gets the others from the driver, so an emit that skips them
// drops a plugin of the project in silence.
//
//  1. Link a program hook, a package without a hook and two emit hooks, each of
//     which only rewrites what the one before it leaves.
//  2. Emit with a transform of the host, then through the linked hooks alone.
//  3. Require the last value of the chain, the text of the program hook, one
//     host call and no diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification EmitWithPluginTransformers and EmitLinkedTransforms emit one Program, and the emitted assignments are read.
// @evidence contracts/testing.md#independent-expectations Zero becomes three only through host, first and second hook in this order; the linked hooks alone leave zero and turn one into three.
// @evidence contracts/testing.md#distinguishing-cases Any other order stops at one or two, a skipped program hook leaves its literal, and an entry without a hook must add nothing.
// @evidence contracts/testing.md#execution-ownership The driver unit hands plugins of this process to its own Program and closes it.
func TestLinkedHooksRunInOrderOnEveryEmit(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"module":"commonjs","target":"es2020","outDir":"bin","strict":true},"files":["index.ts"]}`)
  writeProjectFile(t, root, "index.ts", "export const spec = \"linked-pending\";\nexport const a = 0;\nexport const b = 1;\n")
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true, LinkedPlugins: linkedPlugins(
    &stringRewriteProgramPlugin{from: "linked-pending", to: "linked-applied"},
    linkedNoopPlugin{},
    &numericRewritePlugin{from: "1", to: "2"},
    &numericRewritePlugin{from: "2", to: "3"},
  )})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", err, diagnostics)
  }
  defer program.Close()

  host, err := (&numericRewritePlugin{from: "0", to: "1"}).EmitTransform(driver.PluginContext{})
  if err != nil {
    t.Fatal(err)
  }
  calls := 0
  js := ""
  write := func(_ shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    js += text
    return nil
  }
  for _, lane := range []struct {
    name string
    emit func() ([]driver.Diagnostic, error)
    want string
  }{
    {"beside a host transform", func() ([]driver.Diagnostic, error) {
      return program.EmitWithPluginTransformers([]driver.PluginTransform{func(ec *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
        calls++
        return host(ec, sf)
      }}, write)
    }, "exports.a = 3;"},
    {"alone", func() ([]driver.Diagnostic, error) { return program.EmitLinkedTransforms(write) }, "exports.a = 0;"},
  } {
    js = ""
    if diagnostics, err := lane.emit(); err != nil || len(diagnostics) != 0 {
      t.Fatalf("%s: %v %v", lane.name, err, diagnostics)
    }
    for _, want := range []string{lane.want, "exports.b = 3;", `exports.spec = "linked-applied";`} {
      if !strings.Contains(js, want) {
        t.Errorf("%s: %q is missing:\n%s", lane.name, want, js)
      }
    }
  }
  if calls != 1 {
    t.Errorf("the host transform ran %d times over one source", calls)
  }
  if diagnostics := program.Diagnostics(); len(diagnostics) != 0 {
    t.Errorf("clean hooks reported %v", diagnostics)
  }
}
