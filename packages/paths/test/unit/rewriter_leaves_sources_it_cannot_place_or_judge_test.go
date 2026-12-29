package paths_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"

  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestRewriterLeavesSourcesItCannotPlaceOrJudge verifies what the paths plugin
// does not rewrite when the project gives it too little.
//
// A rewrite needs an alias, the output directory of the importing file and, for
// a require call, a checker. Without the last, nobody knows whether the name is
// the CommonJS loader. A guess would break an ordinary function called require.
//
//  1. Ask for a projection outside a Program and expect none.
//  2. Load a project without aliases and one without an outDir as a resident host does, and expect the parsed trees.
//  3. Load a project whose rootDir leaves out a source, and expect the import in that source and the import of it to stay beside one that changes.
//  4. Apply the aliases without a checker, and expect only the import to change.
//
// @evidence contracts/testing.md#behavioral-verification The registered plugin and the rewriter of a real Program run on sources with an import and a require call. Trees are compared by identity and a source by its printed specifiers.
// @evidence contracts/testing.md#independent-expectations The compiler emits below outDir only what lies below rootDir. The layout src/value.ts with rootDir src fixes "./value.js", and src/nested/inner.ts with rootDir src/nested fixes "./inner.js".
// @evidence contracts/testing.md#distinguishing-cases One source below rootDir imports a module there and one beside it, so only the place of the target separates the two names. Only the missing checker keeps the require call beside a rewritten import.
// @evidence contracts/testing.md#execution-ownership The case loads five noLib Programs of a t-owned project in the Go test process and starts no process.
func TestRewriterLeavesSourcesItCannotPlaceOrJudge(t *testing.T) {
  registered, ok := registeredPlugins()[0].(interface {
    SourceTransform(driver.PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error)
  })
  if !ok {
    t.Fatal("the paths plugin offers no projection")
  }
  if project, err := registered.SourceTransform(driver.PluginContext{}); project != nil || err != nil {
    t.Fatalf("a projection without a Program: %t %v", project != nil, err)
  }

  const (
    options = `"target":"ES2022","module":"CommonJS","moduleResolution":"Bundler","noLib":true,"types":[]`
    aliases = `,"paths":{"@/*":["./src/*"]}`
  )
  root := shared.SeedProject(t, map[string]string{
    "plain.json":          `{"compilerOptions":{` + options + `,"outDir":"dist","rootDir":"src"},"files":["src/value.ts"]}`,
    "in-place.json":       `{"compilerOptions":{` + options + aliases + `},"files":["src/main.ts"]}`,
    "nested.json":         `{"compilerOptions":{` + options + aliases + `,"outDir":"dist","rootDir":"src/nested"},"files":["src/main.ts","src/nested/entry.ts"]}`,
    "tsconfig.json":       `{"compilerOptions":{` + options + aliases + `,"outDir":"dist","rootDir":"src"},"files":["src/main.ts"]}`,
    "src/main.ts":         `import { value } from "@/value"; export const loaded = [value, require("@/value")];`,
    "src/value.ts":        `export const value = 1;`,
    "src/nested/entry.ts": `import { value } from "@/value"; import { inner } from "@/nested/inner"; export const entry = [value, inner];`,
    "src/nested/inner.ts": `export const inner = 2;`,
  })
  t.Setenv(driver.LinkedPluginsEnv, pathsManifest(t))
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
  snapshot := filepath.Join(t.TempDir(), "snapshot.json")
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", snapshot)
  // load returns the Program with its parsed tree and its projected tree of name.
  load := func(config, name string) (*driver.Program, *shimast.SourceFile, *shimast.SourceFile) {
    t.Helper()
    writeFile(t, snapshot, `{"version":1,"id":"unit","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
    program, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, config), driver.LoadProgramOptions{SourceOutput: true, IncrementalDiagnostics: true})
    if err != nil || len(diagnostics) != 0 || program == nil {
      t.Fatalf("load %s: program=%v diagnostics=%v error=%v", config, program != nil, diagnostics, err)
    }
    t.Cleanup(func() { _ = program.Close() })
    if err := program.ApplyLinkedPlugins(); err != nil {
      t.Fatal(err)
    }
    find := func(files []*shimast.SourceFile) *shimast.SourceFile {
      for _, file := range files {
        if filepath.Base(string(file.FileName())) == name {
          return file
        }
      }
      t.Fatalf("%s misses %s", config, name)
      return nil
    }
    return program, find(program.TSProgram.SourceFiles()), find(program.SourceFiles())
  }

  plainProgram, parsedPlain, projectedPlain := load("plain.json", "value.ts")
  if parsedPlain != projectedPlain {
    t.Error("a project without aliases got a new tree")
  }
  if appliedPlugin, ok := registeredPlugins()[0].(driver.ProgramPlugin); !ok {
    t.Fatal("the paths plugin is not a ProgramPlugin")
  } else if err := appliedPlugin.ApplyProgram(plainProgram, driver.PluginContext{}); err != nil {
    t.Fatalf("ApplyProgram without aliases failed: %v", err)
  }
  if _, parsed, projected := load("in-place.json", "main.ts"); parsed != projected {
    t.Error("a project without an outDir got a new tree")
  }

  requireSpecifiers := func(label string, file *shimast.SourceFile, want ...string) {
    t.Helper()
    text := shimprinter.EmitSourceFile(shimprinter.NewPrinter(shimprinter.PrinterOptions{}, shimprinter.PrintHandlers{}, nil), file)
    for _, specifier := range want {
      if !strings.Contains(text, specifier) {
        t.Errorf("%s: no %s in:\n%s", label, specifier, text)
      }
    }
  }
  if _, parsed, projected := load("nested.json", "main.ts"); parsed != projected {
    t.Error("a source outside the rootDir got a new tree")
  }
  _, _, entry := load("nested.json", "entry.ts")
  requireSpecifiers("a target outside the rootDir", entry, `from "@/value"`, `from "./inner.js"`)

  program, main, projected := load("tsconfig.json", "main.ts")
  if main == projected {
    t.Fatal("the project with an alias got no new tree")
  }
  unchecked := pathsNewRewriter(program)
  unchecked.checker = nil
  pathsApply(unchecked, main)
  requireSpecifiers("without a checker", main, `from "./value.js"`, `require("@/value")`)
}
