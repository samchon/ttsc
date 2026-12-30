package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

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

// TestLinkedHookErrorsStopEveryLane verifies that the error of a program hook
// ends the emit and is reported, whichever call ran the hook first.
//
// The accessors of the source files run the hooks and cannot return an error.
// The Program keeps it, or the next emit would take the hook for applied and
// publish the output of a half-changed project.
//
//  1. Link a hook that fails, over a source with a type error of its own.
//  2. Emit at once, after SourceFiles and after SourceFile.
//  3. Emit through every other lane, and ask for a declaration shape.
//  4. Require one hook call, its error from each lane and a later apply, no
//     output, and its message beside the finding of the compiler.
//
// @evidence contracts/testing.md#behavioral-verification SourceFiles, SourceFile, EmitWithPluginTransformers, EmitAllRaw, EmitIncremental, DeclarationShapeDigest, ApplyLinkedPlugins and Diagnostics run over real Programs; hook calls, errors and writes are read.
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
    count := func(shimtspath.RootedFilePath, string, *shimcompiler.WriteFileData) error {
      writes++
      return nil
    }
    _, _, native := program.EmitAllRaw(count)
    _, _, _, incremental := program.EmitIncremental(nil, count)
    _, shape := program.DeclarationShapeDigest(program.TSProgram.SourceFiles()[0])
    for lane, err := range map[string]error{"native": native, "incremental": incremental, "declaration shape": shape} {
      if err != errLinkedApplyBoom || writes != 0 {
        t.Errorf("%s: the %s lane answered %v and wrote %d files", row.name, lane, err, writes)
      }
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
