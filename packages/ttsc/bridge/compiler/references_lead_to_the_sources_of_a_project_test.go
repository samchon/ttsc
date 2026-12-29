package compiler

import (
  "maps"
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// TestReferencesLeadToTheSourcesOfAProject verifies that a file which names an
// output of a referenced project counts the source that stands in for it.
//
// The Program holds no file under the output's name. A lookup that stops there
// loses the edge, and an edit of the source leaves its reader as it was.
//
//  1. Load a project that names one output by a path, one by a path without an
//     extension, one by a type directive and one by an import. None is built.
//  2. Require the three sources from each way to ask for references.
//  3. Require the same sources when every name is dropped.
//
// @evidence contracts/testing.md#behavioral-verification The exported lookups and the watch's own dropped-name lookup run over a Program that the compiler loaded from the sources.
// @evidence contracts/testing.md#independent-expectations The project reference maps dist to src, which gives the source of each output that the file names.
// @evidence contracts/testing.md#distinguishing-cases Each form of reference names a source that no other form names, so a form that finds nothing leaves its source out.
// @evidence contracts/testing.md#execution-ownership Go unit over the compiler's map filesystem; it writes nothing and starts no process.
func TestReferencesLeadToTheSourcesOfAProject(t *testing.T) {
  disk := vfstest.FromMap(map[string]any{
    "/repo/app/tsconfig.json": `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},"files":["main.ts","loads.ts"],"references":[{"path":"../lib"}]}`,
    "/repo/app/main.ts": "/// <reference path=\"../lib/dist/path.d.ts\" />\n/// <reference path=\"../lib/dist/bare\" />\n" +
      "/// <reference types=\"lib/directive\" />\nimport \"lib/module\";\n",
    // The compiler asks the bare disk for a path directive, so another file loads these.
    "/repo/app/loads.ts":         "import \"lib/path\";\nimport \"lib/bare\";\n",
    "/repo/lib/tsconfig.json":    `{"compilerOptions":{"composite":true,"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"include":["src"]}`,
    "/repo/lib/package.json":     `{"name":"lib","exports":{"./*":{"types":"./dist/*.d.ts"}}}`,
    "/repo/lib/src/path.ts":      "declare const path: number;\n",
    "/repo/lib/src/bare.ts":      "declare const bare: number;\n",
    "/repo/lib/src/directive.ts": "declare const directive: number;\n",
    "/repo/lib/src/module.ts":    "export const module = 1;\n",
    "/repo/node_modules/lib":     vfstest.Symlink("/repo/lib"),
  }, tspath.CaseSensitive)
  program := loadMemoryProgram(t, disk, "/repo/app/tsconfig.json", true)
  main := program.GetSourceFile("/repo/app/main.ts")
  want := []tspath.PathKey{"/repo/lib/src/bare.ts", "/repo/lib/src/directive.ts", "/repo/lib/src/module.ts", "/repo/lib/src/path.ts"}

  var resolved []tspath.PathKey
  references, missing := GetResolvedReferences(program, main)
  for _, reference := range references {
    resolved = append(resolved, reference.PathKey())
  }
  slices.Sort(resolved)
  if !slices.Equal(resolved, want) || missing {
    t.Errorf("resolved references %v (missing %v), want %v", resolved, missing, want)
  }

  dropped := slices.Sorted(maps.Keys(ResolutionsOf(program).droppedTargets(ProgramResolutions{}, program, main.PathKey())))
  if names := []tspath.PathKey{"/repo/lib/src/directive.ts", "/repo/lib/src/module.ts"}; !slices.Equal(dropped, names) {
    t.Errorf("targets of the dropped names %v, want %v", dropped, names)
  }

  // Upstream keeps the bare directive under the path it spells.
  if paths := GetReferencedFilePaths(program, main); !slices.Equal(slices.Sorted(slices.Values(paths)), want) {
    t.Errorf("referenced paths %v, want %v", paths, want)
  }
}
