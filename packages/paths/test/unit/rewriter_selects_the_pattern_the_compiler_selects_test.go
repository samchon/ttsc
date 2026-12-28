package paths_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestRewriterSelectsThePatternTheCompilerSelects verifies that an import covered
// by several patterns of "paths" is rewritten to the module that the checker
// read.
//
//  1. Load a project whose patterns overlap, where each one leads to a module of
//     its own.
//  2. Apply the linked paths plugin.
//  3. Compare each import with the module that its best pattern leads to, and
//     require a name to stay where that pattern leads nowhere.
//  4. Repeat it with the patterns in the opposite order, which decides only
//     between equal prefixes.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram and ApplyLinkedPlugins run the compiler and the registered plugin, and every specifier of the main file is compared with a literal.
// @evidence contracts/testing.md#independent-expectations TypeScript documents the order: an exact name, then the longest text before the wildcard, then the earlier declaration. Every pattern leads to another authored module, so the specifier names the pattern.
// @evidence contracts/testing.md#distinguishing-cases *-styles has the longer text and @app/* the longer prefix. @app/widget exists only for the catch-all, and other/name proves that the catch-all works. A relative name that the catch-all covers as well keeps its own module. The two orders part only the equal prefixes.
// @evidence contracts/testing.md#execution-ownership This named test/unit entry runs two noLib Programs in the shared utility Go process over t-owned projects.
func TestRewriterSelectsThePatternTheCompilerSelects(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, pathsManifest(t))
  patterns := []string{
    `"*-styles":["./src/styles/*"]`,
    `"*":["./src/anywhere/*"]`,
    `"@app/*":["./src/app/*"]`,
    `"@app/main":["./src/entry.ts"]`,
    `"@a/*x":["./src/suffixed/*"]`,
    `"@a/*":["./src/open/*"]`,
  }
  backwards := make([]string, len(patterns))
  for index, pattern := range patterns {
    backwards[len(patterns)-1-index] = pattern
  }
  for _, scenario := range []struct {
    label string
    table []string
    // styles and scoped are the modules that the two pairs of equal prefixes
    // lead to.
    styles string
    scoped string
  }{
    {"the patterns with a suffix first", patterns, "./styles/bar.js", "./suffixed/z.js"},
    {"the patterns without a suffix first", backwards, "./anywhere/bar-styles.js", "./open/zx.js"},
  } {
    t.Run(scenario.label, func(t *testing.T) {
      files := map[string]string{
        "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noLib":true,"types":[],"rootDir":"src","outDir":"dist","paths":{` + strings.Join(scenario.table, ",") + `}},"include":["src"]}`,
        "src/main.ts": `import "@app/main";
import "@app/foo-styles";
import "bar-styles";
import "@a/zx";
import "@app/widget";
import "other/name";
import "./styles/bar";`,
      }
      for _, name := range []string{
        "entry", "app/main", "app/foo-styles", "styles/@app/foo", "styles/bar", "suffixed/z", "open/zx",
        "anywhere/@app/widget", "anywhere/other/name", "anywhere/styles/bar", "anywhere/bar-styles",
      } {
        files["src/"+name+".ts"] = `export {};`
      }
      root := shared.SeedProject(t, files)
      prog, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), driver.LoadProgramOptions{SingleThreaded: true, TsgoArgs: []string{}})
      if err != nil || len(diagnostics) != 0 || prog == nil {
        t.Fatalf("load: program=%v diagnostics=%v error=%v", prog != nil, diagnostics, err)
      }
      defer prog.Close()
      var main *shimast.SourceFile
      for _, file := range prog.TSProgram.SourceFiles() {
        if string(file.FileName()) == filepath.ToSlash(root)+"/src/main.ts" {
          main = file
        }
      }
      if main == nil {
        t.Fatal("missing main.ts")
      }
      authored := []string{"@app/main", "@app/foo-styles", "bar-styles", "@a/zx", "@app/widget", "other/name", "./styles/bar"}
      want := []string{"./entry.js", "./app/foo-styles.js", scenario.styles, scenario.scoped, "@app/widget", "./anywhere/other/name.js", "./styles/bar"}
      if len(main.Imports()) != len(want) {
        t.Fatalf("main.ts has %d imports, want %d", len(main.Imports()), len(want))
      }
      if err := prog.ApplyLinkedPlugins(); err != nil {
        t.Fatal(err)
      }
      for index, literal := range main.Imports() {
        if got := literal.Text(); got != want[index] {
          t.Errorf("%s became %s, want %s", authored[index], got, want[index])
        }
      }
    })
  }
}
