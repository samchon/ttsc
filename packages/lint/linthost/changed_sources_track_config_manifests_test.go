package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestChangedSourcesTrackConfigManifests verifies that an imported JSON
// alias cannot change the lint project's inherited options in place (#3370).
//
//  1. Load a package-selected base, then change the source graph alone.
//  2. Redirect the manifest to a strict base and report just the source name.
//  3. Require a reload and check the new options on an independent load.
//
// @evidence contracts/testing.md#behavioral-verification The lint host reads config and sources and attempts the same changed-source update as a resident command.
// @evidence contracts/testing.md#independent-expectations The two base configs explicitly disagree about strict null checking. A fresh parse verifies the selected one.
// @evidence contracts/testing.md#distinguishing-cases The package is used only by extends. The graph rebuild leaves the inherited configuration live. Equal text under an independent path remains editable.
// @evidence contracts/testing.md#execution-ownership The Go unit supplies a memory project with a physical alias. It starts no compiler or editor process.
func TestChangedSourcesTrackConfigManifests(t *testing.T) {
  root := memoryProjectRoot(t)
  path := func(name string) string { return filepath.ToSlash(filepath.Join(root, name)) }
  const before = `{"tsconfig":"./loose.json"}`
  const after = `{"tsconfig":"./strict.json"}`
  const code = `import "./settings.json"; import "./copy.json";`
  files := map[string]string{
    "tsconfig.json":                    `{"extends":"preset","compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true},"files":["src/main.ts"]}`,
    "node_modules/preset/package.json": before,
    "node_modules/preset/loose.json":   `{"compilerOptions":{"strictNullChecks":false}}`,
    "node_modules/preset/strict.json":  `{"compilerOptions":{"strictNullChecks":true}}`,
    "src/settings.json":                before,
    "src/copy.json":                    before,
    "src/main.ts":                      code,
    "src/extra.ts":                     "export {};",
  }
  load := func() *program {
    t.Helper()
    p, diags, err := loadMemoryProgram(t, root, files, loadProgramOptions{forceNoEmit: true})
    if err != nil || p == nil || len(diags) != 0 {
      t.Fatalf("load: %v %+v", err, diags)
    }
    t.Cleanup(p.close)
    return p
  }
  p := load()
  data, manifest := path("src/settings.json"), path("node_modules/preset/package.json")
  if p.sourceFileByPath(data) == nil || p.parsed.CompilerOptions().StrictNullChecks.IsTrue() {
    t.Fatal("expected an imported JSON file and the loose base")
  }
  disk := configAliasDisk{p.sourceDisk().(memoryProjectFS), tspath.RootedPath(manifest), tspath.RootedPath(data)}
  p.sourceFS = disk
  main := path("src/main.ts")
  disk.Set(main, code+` import "./extra";`)
  if _, loads, ok := p.applyChangedSources([]string{main}, nil); !ok || loads != 1 {
    t.Fatal("expected the new import to rebuild only the graph")
  }
  if p.decidesResolution(path("src/copy.json")) {
    t.Fatal("independent copy was refused")
  }
  disk.Set(data, after)
  disk.Set(manifest, after)
  generation := p.tsProgram
  if updates, loads, ok := p.applyChangedSources([]string{data}, nil); ok || updates != 0 || loads != 0 || p.tsProgram != generation {
    t.Error("lint accepted an extends manifest alias")
  }
  files["src/settings.json"], files["node_modules/preset/package.json"] = after, after
  if !load().parsed.CompilerOptions().StrictNullChecks.IsTrue() {
    t.Fatal("fresh load did not select the strict base")
  }
}
