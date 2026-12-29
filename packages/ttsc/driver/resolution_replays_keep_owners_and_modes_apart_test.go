package driver

import (
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestResolutionReplaysKeepOwnersAndModesApart verifies which places the graph
// lists for each source when one name resolves in more than one way.
//
// A resident host reloads when a listed place appears. One package answers an
// import and a require with different files, a path reference can lead to the
// source behind a built declaration, and a file can appear while the graph is
// made. A place that is lost, or listed for another source, leaves an old output
// or costs a needless load.
//
//  1. Import one unbuilt package in both modes: both places are listed.
//  2. Ask for one of two sources: the other one's places are left out.
//  3. Refer to the built declaration of a referenced project: it is listed, and
//     the source loaded in its place is not.
//  4. Let a missing reference appear after the load: its place stays listed.
//
// @evidence contracts/testing.md#behavioral-verification The production observation replays the resolutions of loaded Programs, and its candidates are read.
// @evidence contracts/testing.md#independent-expectations The package names one file per mode, and each reference names its place in the source text.
// @evidence contracts/testing.md#distinguishing-cases The two modes share a source and a name. A resident target, a redirected one and one that is not loaded take different branches.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over projects in memory.
func TestResolutionReplaysKeepOwnersAndModesApart(t *testing.T) {
  t.Parallel()
  load := func(root string, options LoadProgramOptions) *Program {
    t.Helper()
    options.LinkedPlugins = &[]PluginEntry{}
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", options)
    if err != nil || program == nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", diagnostics, err)
    }
    t.Cleanup(func() { _ = program.Close() })
    return program
  }
  lists := func(label string, candidates []string, path string, want bool) {
    t.Helper()
    if slices.Contains(candidates, path) != want {
      t.Errorf("%s: %q is listed: %v, want %v in %q", label, path, !want, want, candidates)
    }
  }

  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("package.json", `{"type":"module"}`)
  write("node_modules/dep/package.json", `{"name":"dep","version":"1.0.0","exports":{"import":"./esm.d.mts","require":"./cjs.d.cts"}}`)
  write("tsconfig.json", `{"compilerOptions":{"noEmit":true,"module":"nodenext","libReplacement":true,"types":[],"lib":["es5","dom"],"skipDefaultLibCheck":true},"include":["src"]}`)
  one := write("src/one.ts", "/// <reference path=\"./gone.ts\" />\nimport type { A } from \"dep\";\nimport type { B } from \"dep\" with { \"resolution-mode\": \"require\" };\nexport type Both = A | B;\n")
  write("src/two.ts", "/// <reference path=\"./lost.ts\" />\nexport {};\n")
  program := load(root, LoadProgramOptions{FS: residentDisk(root)})
  whole, _ := observeProgramResolutions(program, root, nil)
  lists("the import", whole.Candidates["src/one.ts"], "node_modules/dep/esm.d.mts", true)
  lists("the require", whole.Candidates["src/one.ts"], "node_modules/dep/cjs.d.cts", true)
  lists("the first reference", whole.Candidates["src/one.ts"], "src/gone.ts", true)
  lists("the second reference", whole.Candidates["src/two.ts"], "src/lost.ts", true)
  part, _ := observeProgramResolutions(program, root, map[*shimast.SourceFile]struct{}{program.SourceFile(one): {}})
  lists("one source", part.Candidates["src/one.ts"], "src/gone.ts", true)
  if _, found := part.Candidates["src/two.ts"]; found {
    t.Errorf("a source that was not asked for is listed: %v", part.Candidates)
  }

  built := newMemoryProject(t)
  write = residentFixtureWriter(t, built)
  write("tsconfig.json", `{"compilerOptions":{"noEmit":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/main.ts"],"references":[{"path":"./lib"}]}`)
  write("src/main.ts", "/// <reference path=\"../lib/dist/index.d.ts\" />\nexport {};\n")
  write("lib/tsconfig.json", `{"compilerOptions":{"composite":true,"rootDir":"src","outDir":"dist","types":[],"lib":["es5"]},"files":["src/index.ts"]}`)
  write("lib/src/index.ts", "interface FromLibrary { value: string }\n")
  write("lib/dist/index.d.ts", "interface FromLibrary { value: string }\n")
  redirected, _ := observeProgramResolutions(load(built, LoadProgramOptions{FS: residentDisk(built)}), built, nil)
  lists("the built declaration", redirected.Candidates["src/main.ts"], "lib/dist/index.d.ts", true)
  lists("the loaded source", redirected.Candidates["src/main.ts"], "lib/src/index.ts", false)

  // This disk has no cache, so the replay sees what the load did not.
  moving := newMemoryProject(t)
  write = residentFixtureWriter(t, moving)
  write("tsconfig.json", `{"compilerOptions":{"noEmit":true,"types":[],"noLib":true},"files":["src/main.ts"]}`)
  write("src/main.ts", "/// <reference path=\"./later.ts\" />\nexport {};\n")
  late := load(moving, LoadProgramOptions{FS: memoryDisk(moving)})
  write("src/later.ts", "export {};\n")
  appeared, _ := observeProgramResolutions(late, moving, nil)
  lists("the later file", appeared.Candidates["src/main.ts"], "src/later.ts", true)

  if got, want := compactStringsInOrder([]string{"b", " ", "a", "b"}), []string{"b", "a"}; !slices.Equal(got, want) {
    t.Errorf("compacted to %q, want %q", got, want)
  }
}
