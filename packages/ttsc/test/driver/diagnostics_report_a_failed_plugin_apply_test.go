package driver_test

import (
  "errors"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type diagnosticsApplyErrorPlugin struct{}

func (diagnosticsApplyErrorPlugin) ApplyProgram(*driver.Program, driver.PluginContext) error {
  return errors.New("apply boom")
}

// TestDriverDiagnosticsReportAFailedPluginApply verifies a linked plugin that
// fails to apply reaches a read-only consumer.
//
// `SourceFiles` runs the registered hook and retains its failure in the Program.
// `Diagnostics` reads that latched result alongside the compiler findings, so
// the fixture's semantic error remains visible beside the plugin failure.
// This unit does not invoke the build command or a graph consumer.
//
// `Diagnostics` does not initiate application. This case explicitly reads
// source files first; callers that have not triggered the hook cannot use this
// test as evidence that diagnostics forces it or that every consumer follows
// the same ordering.
//
//  1. Register a linked plugin whose ApplyProgram fails.
//  2. Read the program's source files to perform the registered hook.
//  3. Ask for diagnostics, and assert the failure is among them as an error,
//     with the compiler's own findings still beside it.
//
// @evidence contracts/testing.md#behavioral-verification Calls SourceFiles to perform the actual failing registered plugin application, then Diagnostics must expose apply boom as an error alongside at least one compiler diagnostic.
// @evidence contracts/testing.md#independent-expectations The authored plugin returns apply boom, while a literal string-to-number assignment independently owes a compiler error; neither expectation comes from the returned diagnostic list.
// @evidence contracts/testing.md#distinguishing-cases Plugin failure and a separate semantic error coexist, rejecting replacement of compiler findings by the plugin error; the adjacent clean-plugin entry is the negative control.
// @evidence contracts/testing.md#execution-ownership This owning driver Go unit hands an in-process plugin to its own Program and closes it; no built plugin or compiler host executes.
func TestDriverDiagnosticsReportAFailedPluginApply(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": { "lib":["es5"],"skipDefaultLibCheck":true, "module": "commonjs", "target": "es2020", "strict": true },
  "files": ["index.ts"]
}
`)
  // A real type error too, so the plugin entry is proven to sit alongside the
  // compiler's findings rather than replace them.
  writeProjectFile(t, root, "index.ts", `export const value: number = "not a number";
`)

  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{LinkedPlugins: linkedPlugins(diagnosticsApplyErrorPlugin{})})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected load diagnostics: %#v", diags)
  }
  defer prog.Close()

  // What a consumer does first, and what warms the cached apply outcome.
  _ = prog.SourceFiles()

  found := false
  typecheck := 0
  for _, diagnostic := range prog.Diagnostics() {
    if strings.Contains(diagnostic.Message, "apply boom") {
      found = true
      if !diagnostic.IsError() {
        t.Fatalf("a failed apply must be an error, got severity %v", diagnostic.Severity)
      }
      continue
    }
    if diagnostic.Code != 0 {
      typecheck++
    }
  }
  if !found {
    t.Fatalf("Diagnostics did not report the failed apply: %#v", prog.Diagnostics())
  }
  if typecheck == 0 {
    t.Fatal("the compiler's own diagnostics were lost alongside the plugin entry")
  }
}

// TestDriverDiagnosticsStaySilentWhenPluginsApply Verifies clean linked-plugin application
// adds no plugin diagnostic to compiler results.
//
// The failure-reporting companion links a plugin that rejects application. A plugin whose
// hook does nothing and one that implements no hook at all separate that failure from the
// link itself: a package may register only hooks this pass does not call, and an otherwise
// valid project must not fail or acquire a diagnostic because of it.
//
//  1. Load the clean fixture with a no-op plugin and a plugin without hooks.
//  2. Require the load to report nothing.
//  3. Call SourceFiles to apply them, then require the application to have
//     succeeded and the complete Diagnostics list to stay empty.
//
// @evidence contracts/testing.md#behavioral-verification Loads and applies a real no-op plugin beside one without hooks, and requires a silent load, a nil application outcome and an empty Diagnostics list for the clean authored project.
// @evidence contracts/testing.md#independent-expectations A no-op ApplyProgram, a value without hooks and a valid exported numeric declaration independently owe no error and no plugin or compiler diagnostic.
// @evidence contracts/testing.md#distinguishing-cases Clean application contrasts the adjacent failing plugin plus compiler-error entry, and an absent hook contrasts an idle one; the complete empty-list assertion rejects any spurious diagnostic, not only one error-message spelling.
// @evidence contracts/testing.md#execution-ownership This owning driver Go unit hands the in-process plugins to its own Program and closes it without a product process or installed plugin.
func TestDriverDiagnosticsStaySilentWhenPluginsApply(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": { "lib":["es5"],"skipDefaultLibCheck":true, "module": "commonjs", "target": "es2020" },
  "files": ["index.ts"]
}
`)
  writeProjectFile(t, root, "index.ts", `export const value = 1;
`)

  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{LinkedPlugins: linkedPlugins(diagnosticsApplyOKPlugin{}, linkedNoopPlugin{})})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected load diagnostics: %#v", diags)
  }
  defer prog.Close()

  _ = prog.SourceFiles()
  if err := prog.ApplyLinkedPlugins(); err != nil {
    t.Fatalf("plugins without a failing hook must apply: %v", err)
  }
  if diagnostics := prog.Diagnostics(); len(diagnostics) != 0 {
    t.Fatalf("a clean project and plugin must report no diagnostics: %#v", diagnostics)
  }
}

type diagnosticsApplyOKPlugin struct{}

func (diagnosticsApplyOKPlugin) ApplyProgram(*driver.Program, driver.PluginContext) error {
  return nil
}
