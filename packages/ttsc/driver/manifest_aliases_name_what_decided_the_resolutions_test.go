package driver

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestManifestAliasesNameWhatDecidedTheResolutions verifies which imported files
// also decided the options or the bindings of their Program.
//
// Replacing such a file in place keeps the resolutions it decided before. An
// index without recorded reads takes the manifests that the Program itself
// cached, which is what a host without its own record has.
//
//  1. Load a project that imports JSON files, one of which links to a package
//     manifest and one to the config.
//  2. Ask for each name, with an index that holds no reads.
//  3. Ask without a Program.
//
// @evidence contracts/testing.md#behavioral-verification The exported query answers for the files of a loaded Program.
// @evidence contracts/testing.md#independent-expectations The authored links state which names lead to a manifest or a config.
// @evidence contracts/testing.md#distinguishing-cases A manifest by its name, by its target's name and by its target's identity stand beside a plain file.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one project in memory.
func TestManifestAliasesNameWhatDecidedTheResolutions(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  const manifest = `{"type":"module","imports":{"#value":"./src/value.ts"}}`
  config := write("tsconfig.json", `{"compilerOptions":{"noEmit":true,"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
  source := write("package.json", manifest)
  linked := write("src/linked.json", manifest)
  settings := write("src/settings.json", "{}")
  plain := write("src/plain.json", "{}")
  original := write("shared/manifest.json", manifest)
  write("src/value.ts", "export const value = 1;\n")
  write("src/index.ts", "import './linked.json';\nimport './settings.json';\nimport './plain.json';\nexport { value } from '#value';\n")
  disk := compilerFS(aliasedDisk{memoryDisk(root), map[shimtspath.RootedPath]shimtspath.RootedPath{
    shimtspath.RootedPath(linked):   shimtspath.RootedPath(original),
    shimtspath.RootedPath(source):   shimtspath.RootedPath(original),
    shimtspath.RootedPath(settings): shimtspath.RootedPath(config),
  }})
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: disk, LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()
  aliases := ManifestAliases{}
  for name, want := range map[string]bool{source: true, linked: true, settings: true, config: true, plain: false} {
    if got := aliases.IsResolutionInput(program.TSProgram, program.ParsedConfig, disk, shimtspath.RootedFilePath(name)); got != want {
      t.Errorf("%s decided the resolutions: %v, want %v", name, got, want)
    }
  }
  if (&ManifestAliases{}).IsResolutionInput(nil, nil, disk, shimtspath.RootedFilePath(settings)) {
    t.Error("a config decided the resolutions of no Program")
  }
}
