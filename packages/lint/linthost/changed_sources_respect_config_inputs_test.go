package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestChangedSourcesRespectConfigInputs verifies that a config change
// reported as a TypeScript edit leaves the old Program untouched (#3450).
//
//  1. Load a source sharing its path identity with an inherited config.
//  2. Report an unchanged file and then a change through the source alone.
//  3. Require reload for either link direction and a nested response source.
//
// @evidence contracts/testing.md#behavioral-verification The actual lint host processes changes against a loaded Program.
// @evidence contracts/testing.md#independent-expectations The authored extends and physical link make the input part of configuration.
// @evidence contracts/testing.md#distinguishing-cases An unchanged save keeps the Program. Both link directions require reload once the shared bytes change.
// @evidence contracts/testing.md#execution-ownership This Go test supplies private memory files and closes each Program.
func TestChangedSourcesRespectConfigInputs(t *testing.T) {
  root := memoryProjectRoot(t)
  path := func(name string) string { return filepath.ToSlash(filepath.Join(root, name)) }
  files := map[string]string{
    "tsconfig.json": `{"extends":"./base.json","compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},"files":["src/data.ts","src/args.ts","src/main.ts"]}`,
    "base.json":     "{}",
    "src/data.ts":   "{}",
    "outer.args":    "@src/args.ts",
    "src/args.ts":   " ",
    "src/main.ts":   "export {};",
    "src/extra.ts":  "export {};",
  }
  data, base := path("src/data.ts"), path("base.json")
  for _, row := range []struct{ name, link, target string }{
    {"a source links to the config", data, base},
    {"the config links to a source", base, data},
  } {
    t.Run(row.name, func(t *testing.T) {
      p, diags, err := loadMemoryProgram(t, root, files, loadProgramOptions{forceNoEmit: true, tsgoArgs: []string{"@outer.args"}})
      if err != nil || p == nil || len(diags) != 0 {
        t.Fatalf("load: %v %+v", err, diags)
      }
      t.Cleanup(p.close)
      disk := configAliasDisk{p.sourceDisk().(memoryProjectFS), tspath.RootedPath(row.link), tspath.RootedPath(row.target)}
      p.sourceFS = disk
      main := path("src/main.ts")
      disk.Set(main, "import './extra';")
      if _, loads, ok := p.applyChangedSources([]string{main}, nil); !ok || loads != 1 {
        t.Fatal("expected a graph-only rebuild")
      }
      generation := p.tsProgram
      if _, _, ok := p.applyChangedSources([]string{data}, nil); !ok || p.tsProgram != generation {
        t.Fatal("unchanged source forced a reload")
      }
      disk.Set(data, "{ }")
      disk.Set(base, "{ }")
      if updates, loads, ok := p.applyChangedSources([]string{data}, nil); ok || updates != 0 || loads != 0 || p.tsProgram != generation {
        t.Errorf("lint replaced a config alias %s", row.link)
      }
      response := path("src/args.ts")
      disk.Set(response, "--strictNullChecks")
      if _, _, ok := p.applyChangedSources([]string{response}, nil); ok || p.tsProgram != generation {
        t.Error("lint replaced a nested response file")
      }
    })
  }
}
