package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type sharedFilesMutatingProbe struct{}

func (sharedFilesMutatingProbe) ApplyProgram(*driver.Program, driver.PluginContext) error {
  return nil
}

type sharedFilesCheckingProbe struct{ sharedFilesMutatingProbe }

func (sharedFilesCheckingProbe) CheckProgram(*driver.Program, driver.PluginContext) error {
  return nil
}

// TestDriverParsedFilesAreSharedOnlyBetweenASTKeepingPrograms verifies that
// LoadProgramOptions.ParsedFiles shares parsed files between Programs of
// different projects only when no linked plugin can change their ASTs.
//
// A resident host serves several workspace projects from one process, and
// their Programs share the files they parse (samchon/ttsc#2087). A
// ProgramPlugin may rewrite a loaded Program's ASTs in place, so a Program
// with one must neither take another project's tree nor offer its own.
//
//  1. Load a project and then a second one importing its source over one
//     cache; require the second to take the first's source and default
//     library.
//  2. Register a ProgramPlugin and load the second project again with a clean
//     donor; require it to parse its own copy.
//  3. Borrow the clean tree for a declared read-only check and reject apply.
//  4. Load the second project with ReadOnly under each plugin; require it to
//     share the tree, run only a declared read-only check and refuse to apply.
//  5. Unregister the plugin and load a third project over the cache; require it
//     to take the first project's tree, not the copy the plugin's Program made.
//
// @evidence contracts/testing.md#behavioral-verification Real Programs load over one parse cache, and sharing is observed through their SourceFile pointers.
// @evidence contracts/testing.md#independent-expectations The expected sharing follows from which loads have a ProgramPlugin registered, stated per step.
// @evidence contracts/testing.md#distinguishing-cases Programs without plugins share, a Program with a ProgramPlugin parses its own copy, and a later Program takes the clean tree rather than that copy.
// @evidence contracts/testing.md#execution-ownership External driver test over temporary projects; the plugin registry and manifest variable are reset by the test.
func TestDriverParsedFilesAreSharedOnlyBetweenASTKeepingPrograms(t *testing.T) {
  runAlone(t)
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)
  root := t.TempDir()
  config := `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler"},"include":["src"]}`
  writeProjectFile(t, root, "alpha/tsconfig.json", config)
  writeProjectFile(t, root, "alpha/src/index.ts", "export const alpha = 1;\n")
  for _, name := range []string{"beta", "gamma"} {
    writeProjectFile(t, root, name+"/tsconfig.json", config)
    writeProjectFile(t, root, name+"/src/index.ts", "import { alpha } from \"../../alpha/src/index\";\nexport const value = alpha;\n")
  }
  cache := shimcompiler.NewParsedFileCache()
  load := func(name string, donor *driver.Program, checkOnly bool) *driver.Program {
    t.Helper()
    prog, diags, err := driver.LoadProgram(filepath.Join(root, name), "tsconfig.json", driver.LoadProgramOptions{ParsedFiles: cache, LendFrom: donor, CheckLinkedPluginsOnly: checkOnly})
    if err != nil || len(diags) != 0 {
      t.Fatalf("%s: load: %v %v", name, err, diags)
    }
    t.Cleanup(func() { _ = prog.Close() })
    return prog
  }
  alphaSource := filepath.Join(root, "alpha", "src", "index.ts")

  alpha := load("alpha", nil, false)
  beta := load("beta", nil, false)
  if sourceFile(t, beta, alphaSource) != sourceFile(t, alpha, alphaSource) {
    t.Fatal("a second project parsed the first project's source again")
  }
  if libraryFile(t, beta) != libraryFile(t, alpha) {
    t.Fatal("a second project parsed the default library again")
  }

  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"mutating","stage":"transform"}]`)
  driver.RegisterPlugin(sharedFilesMutatingProbe{})
  mutating := load("beta", beta, false)
  if sourceFile(t, mutating, alphaSource) == sourceFile(t, alpha, alphaSource) {
    t.Fatal("a Program whose plugin may rewrite ASTs took another project's tree")
  }

  resetLinkedPluginRegistry()
  driver.RegisterPlugin(sharedFilesCheckingProbe{})
  checked := load("beta", beta, true)
  if sourceFile(t, checked, alphaSource) != sourceFile(t, beta, alphaSource) {
    t.Fatal("the read-only check did not borrow an unchanged source")
  }
  if err := checked.CheckLinkedPlugins(); err != nil {
    t.Fatalf("read-only linked check: %v", err)
  }
  if err := checked.ApplyLinkedPlugins(); err == nil {
    t.Fatal("the read-only borrower accepted mutating hooks")
  }

  for _, c := range []struct {
    name   string
    plugin any
    checks bool
  }{{"checking", sharedFilesCheckingProbe{}, true}, {"mutating", sharedFilesMutatingProbe{}, false}} {
    resetLinkedPluginRegistry()
    driver.RegisterPlugin(c.plugin)
    kept, diags, err := driver.LoadProgram(filepath.Join(root, "beta"), "tsconfig.json", driver.LoadProgramOptions{ParsedFiles: cache, ReadOnly: true})
    if err != nil || len(diags) != 0 {
      t.Fatalf("%s: read-only load: %v %v", c.name, err, diags)
    }
    if sourceFile(t, kept, alphaSource) != sourceFile(t, alpha, alphaSource) {
      t.Errorf("%s: a read-only Program parsed a shared source again", c.name)
    }
    if err := kept.CheckLinkedPlugins(); (err == nil) != c.checks {
      t.Errorf("%s: read-only linked check: %v", c.name, err)
    }
    if err := kept.ApplyLinkedPlugins(); err == nil || !strings.Contains(err.Error(), "ReadOnly") {
      t.Errorf("%s: read-only apply: %v", c.name, err)
    }
    if err := kept.Close(); err != nil {
      t.Error(err)
    }
  }

  resetLinkedPluginRegistry()
  t.Setenv(driver.LinkedPluginsEnv, "")
  gamma := load("gamma", nil, false)
  if got := sourceFile(t, gamma, alphaSource); got != sourceFile(t, alpha, alphaSource) || got == sourceFile(t, mutating, alphaSource) {
    t.Fatal("a later project did not take the tree of the Program without plugins")
  }
}

// sourceFile is prog's parsed file for name.
func sourceFile(t *testing.T, prog *driver.Program, name string) *shimast.SourceFile {
  t.Helper()
  want := filepath.ToSlash(name)
  for _, file := range prog.TSProgram.SourceFiles() {
    if strings.EqualFold(string(file.FileName()), want) {
      return file
    }
  }
  t.Fatalf("the Program lacks %s", name)
  return nil
}

// libraryFile is one default library file of prog.
func libraryFile(t *testing.T, prog *driver.Program) *shimast.SourceFile {
  t.Helper()
  for _, file := range prog.TSProgram.SourceFiles() {
    if strings.Contains(filepath.Base(string(file.FileName())), "lib.") && strings.HasSuffix(string(file.FileName()), ".d.ts") {
      return file
    }
  }
  t.Fatal("the Program has no default library")
  return nil
}
