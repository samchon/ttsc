package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

type sharedFilesMutatingProbe struct{}

func (sharedFilesMutatingProbe) ApplyProgram(*driver.Program, driver.PluginContext) error {
  return nil
}

type sharedFilesCheckingProbe struct{ sharedFilesMutatingProbe }

// CheckProgram asks for the apply pass, as a source access inside a check does.
// It must not start there: a borrowed or read-only Program would refuse it.
func (sharedFilesCheckingProbe) CheckProgram(program *driver.Program, _ driver.PluginContext) error {
  return program.ApplyLinkedPlugins()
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
//  2. Load the second project again with a ProgramPlugin linked and a clean
//     donor; require it to parse its own copy.
//  3. Borrow the clean tree for a declared read-only check and reject apply.
//     Borrow nothing for a check that may mutate or from a donor whose trees
//     may be rewritten, and let that load apply.
//     Load the second project with ReadOnly under each plugin; require it to
//     share the tree, run only a declared read-only check and refuse to apply.
//  4. Load a third project without a plugin over the cache; require it
//     to take the first project's tree, not the copy the plugin's Program made.
//
// @evidence contracts/testing.md#behavioral-verification Real Programs load over one parse cache, and sharing is observed through their SourceFile pointers.
// @evidence contracts/testing.md#independent-expectations The expected sharing follows from which loads have a ProgramPlugin registered, stated per step.
// @evidence contracts/testing.md#distinguishing-cases Programs without plugins share, a Program with a ProgramPlugin parses its own copy, and a later Program takes the clean tree rather than that copy.
// @evidence contracts/testing.md#execution-ownership External driver test over temporary projects; each load is handed its own plugins.
func TestDriverParsedFilesAreSharedOnlyBetweenASTKeepingPrograms(t *testing.T) {
  runAlone(t)
  libraryfixture.ParseOwn(t)
  root := t.TempDir()
  config := `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler"},"include":["src"]}`
  writeProjectFile(t, root, "alpha/tsconfig.json", config)
  writeProjectFile(t, root, "alpha/src/index.ts", "export const alpha = 1;\n")
  for _, name := range []string{"beta", "gamma"} {
    writeProjectFile(t, root, name+"/tsconfig.json", config)
    writeProjectFile(t, root, name+"/src/index.ts", "import { alpha } from \"../../alpha/src/index\";\nexport const value = alpha;\n")
  }
  cache := shimcompiler.NewParsedFileCache()
  load := func(name string, donor *driver.Program, checkOnly bool, plugins ...any) *driver.Program {
    t.Helper()
    prog, diags, err := driver.LoadProgram(filepath.Join(root, name), "tsconfig.json", driver.LoadProgramOptions{ParsedFiles: cache, LendFrom: donor, CheckLinkedPluginsOnly: checkOnly, LinkedPlugins: linkedPlugins(plugins...)})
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

  mutating := load("beta", beta, false, sharedFilesMutatingProbe{})
  if sourceFile(t, mutating, alphaSource) == sourceFile(t, alpha, alphaSource) {
    t.Fatal("a Program whose plugin may rewrite ASTs took another project's tree")
  }

  checked := load("beta", beta, true, sharedFilesCheckingProbe{})
  if sourceFile(t, checked, alphaSource) != sourceFile(t, beta, alphaSource) {
    t.Fatal("the read-only check did not borrow an unchanged source")
  }
  if err := checked.CheckLinkedPlugins(); err != nil {
    t.Fatalf("read-only linked check: %v", err)
  }
  if err := checked.ApplyLinkedPlugins(); err == nil || !strings.Contains(err.Error(), "borrowed ASTs") {
    t.Fatal("the read-only borrower accepted mutating hooks")
  }

  for _, c := range []struct {
    name      string
    donor     *driver.Program
    checkOnly bool
    plugins   []any
  }{
    {"a check that may rewrite its trees", beta, true, []any{sharedFilesMutatingProbe{}}},
    {"a load that is more than a check", beta, false, []any{sharedFilesCheckingProbe{}}},
    {"a donor whose trees may be rewritten", mutating, true, []any{sharedFilesCheckingProbe{}}},
    {"such a donor for a load without plugins", mutating, false, nil},
  } {
    kept := load("beta", c.donor, c.checkOnly, c.plugins...)
    if sourceFile(t, kept, alphaSource) == sourceFile(t, c.donor, alphaSource) {
      t.Errorf("%s: the load took the donor's tree", c.name)
    }
    if err := kept.ApplyLinkedPlugins(); err != nil {
      t.Errorf("%s: a load that borrowed nothing refused its plugins: %v", c.name, err)
    }
  }

  for _, c := range []struct {
    name   string
    plugin any
    checks bool
  }{{"checking", sharedFilesCheckingProbe{}, true}, {"mutating", sharedFilesMutatingProbe{}, false}} {
    kept, diags, err := driver.LoadProgram(filepath.Join(root, "beta"), "tsconfig.json", driver.LoadProgramOptions{ParsedFiles: cache, ReadOnly: true, LinkedPlugins: linkedPlugins(c.plugin)})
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
