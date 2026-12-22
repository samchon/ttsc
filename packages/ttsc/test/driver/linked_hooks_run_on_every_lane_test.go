package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// numericRewritePlugin is an EmitTransformPlugin that replaces every numeric
// literal `from` with `to`, so a chain of them shows its order in its result.
type numericRewritePlugin struct {
  from string
  to   string
}

func (p *numericRewritePlugin) EmitTransform(_ driver.PluginContext) (driver.PluginTransform, error) {
  from, to := p.from, p.to
  return func(ec *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
    var v *shimast.NodeVisitor
    visit := func(n *shimast.Node) *shimast.Node {
      if n != nil && n.Kind == shimast.KindNumericLiteral && n.Text() == from {
        return ec.Factory.NewNumericLiteral(to, 0)
      }
      return v.VisitEachChild(n)
    }
    v = ec.NewNodeVisitor(visit)
    return v.VisitSourceFile(sf)
  }, nil
}

// stringRewriteProgramPlugin is a ProgramPlugin shaped like @ttsc/paths: it
// changes string literals in place, so only an emit that ran it shows them.
type stringRewriteProgramPlugin struct {
  from string
  to   string
}

func (p *stringRewriteProgramPlugin) ApplyProgram(prog *driver.Program, _ driver.PluginContext) error {
  for _, sf := range prog.SourceFiles() {
    rewriteStringLiterals(sf.AsNode(), p.from, p.to)
  }
  return nil
}

func rewriteStringLiterals(node *shimast.Node, from, to string) {
  if node == nil {
    return
  }
  if node.Kind == shimast.KindStringLiteral && node.Text() == from {
    node.AsStringLiteral().Text = to
    node.Flags |= shimast.NodeFlagsSynthesized
    node.Loc = shimcore.UndefinedTextRange()
  }
  node.ForEachChild(func(child *shimast.Node) bool {
    rewriteStringLiterals(child, from, to)
    return false
  })
}

type applyErrorProgramPlugin struct {
  calls *int
}

func (p applyErrorProgramPlugin) ApplyProgram(*driver.Program, driver.PluginContext) error {
  *p.calls++
  return errLinkedApplyBoom
}

var errLinkedApplyBoom = &linkedApplyError{}

type linkedApplyError struct{}

func (*linkedApplyError) Error() string { return "linked apply boom" }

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

// TestLinkedHookErrorsStopEveryLane verifies that the error of a program hook
// ends the emit and is reported, whichever call ran the hook first.
//
// The accessors of the source files run the hooks and cannot return an error.
// The Program keeps it, or the next emit would take the hook for applied and
// publish the output of a half-changed project.
//
//  1. Link a hook that fails, over a source with a type error of its own.
//  2. Emit at once, after SourceFiles and after SourceFile.
//  3. Require one hook call, its error from the emit and a later apply, no
//     output, and its message beside the finding of the compiler.
//
// @evidence contracts/testing.md#behavioral-verification SourceFiles, SourceFile, EmitWithPluginTransformers, ApplyLinkedPlugins and Diagnostics run over real Programs; hook calls, errors and writes are read.
// @evidence contracts/testing.md#independent-expectations The hook returns one error value, and the authored source is a TS2322 by itself.
// @evidence contracts/testing.md#distinguishing-cases Each accessor must have run the hook before the emit, no accessor must not, and the type error alone would not stop this emit.
// @evidence contracts/testing.md#execution-ownership The driver unit hands a plugin of this process to its own Programs and closes them.
func TestLinkedHookErrorsStopEveryLane(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"module":"commonjs","target":"es2020","outDir":"bin","strict":true},"files":["index.ts"]}`)
  writeProjectFile(t, root, "index.ts", "export const value: number = \"text\";\n")
  for _, row := range []struct {
    name  string
    first func(program *driver.Program) bool
  }{
    {"emit", nil},
    {"SourceFiles", func(program *driver.Program) bool { return len(program.SourceFiles()) == 1 }},
    {"SourceFile", func(program *driver.Program) bool { return program.SourceFile(filepath.Join(root, "index.ts")) != nil }},
  } {
    calls := 0
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true, LinkedPlugins: linkedPlugins(applyErrorProgramPlugin{calls: &calls})})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("%s: load: %v %v", row.name, err, diagnostics)
    }
    t.Cleanup(func() { _ = program.Close() })
    if row.first != nil {
      if !row.first(program) || calls != 1 {
        t.Errorf("%s: the source is missing or the hook ran %d times before the emit", row.name, calls)
      }
    }
    writes := 0
    _, err = program.EmitWithPluginTransformers(nil, func(shimtspath.RootedFilePath, string, *shimcompiler.WriteFileData) error {
      writes++
      return nil
    })
    if err != errLinkedApplyBoom || writes != 0 {
      t.Errorf("%s: the emit answered %v and wrote %d files", row.name, err, writes)
    }
    if err := program.ApplyLinkedPlugins(); err != errLinkedApplyBoom || calls != 1 {
      t.Errorf("%s: a later apply answered %v after %d calls", row.name, err, calls)
    }
    hook, compiler := false, false
    for _, diagnostic := range program.Diagnostics() {
      hook = hook || (diagnostic.IsError() && strings.Contains(diagnostic.Message, "linked apply boom"))
      compiler = compiler || diagnostic.Code == 2322
    }
    if !hook || !compiler {
      t.Errorf("%s: reported the hook %v and the compiler %v", row.name, hook, compiler)
    }
  }
}
