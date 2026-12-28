package evidence

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestANameLikeAJavaScriptFileAlsoFindsADirectory verifies a specifier that
// ends in a JavaScript extension reaches every module TypeScript finds for it.
//
// Such a name usually stands for the source beside it. The search ended there,
// so a re-export of the directory `chart.js` led nowhere outside the Program.
//
//  1. Place modules whose names end in an extension, in memory and outside the
//     Program, and a package whose entry is such a directory.
//  2. Resolve one specifier per kind from a loose loader and from one that
//     stays below a declared root.
//  3. Require the authored module, and no question about an appended name when
//     the source beside it exists.
//
// @evidence contracts/testing.md#behavioral-verification typeScriptLoader.resolve answers each specifier as it does for a citation and a re-export.
// @evidence contracts/testing.md#independent-expectations TypeScript tries the sources a JavaScript name stands for, then appended extensions, then the index file of a directory. That order fixes every row.
// @evidence contracts/testing.md#distinguishing-cases Each emitted extension, a directory, an appended extension, a name that has all three, a directory named like a source, a package entry and a name without any module stand side by side.
// @evidence contracts/testing.md#execution-ownership TestANameLikeAJavaScriptFileAlsoFindsADirectory is a Go unit entry whose files exist in memory only.
func TestANameLikeAJavaScriptFileAlsoFindsADirectory(t *testing.T) {
  const module = "export const value = 1;\n"
  files := map[string]string{
    "node_modules/chart.js/package.json":      `{"types":"./dist/chart.js"}`,
    "node_modules/chart.js/dist/chart.js.ts":  module,
    "node_modules/chart.js/dist/chart.mjs.ts": module,
  }
  for _, name := range []string{
    "src/folder.js/index.ts", "src/view.jsx/index.tsx", "src/late.mjs/index.d.ts", "src/old.cjs/index.ts",
    "src/dotted.js.ts",
    "src/all.ts", "src/all.js.ts", "src/all.js/index.ts",
    "src/both.js.ts", "src/both.js/index.ts",
    "src/source.ts/index.ts",
  } {
    files[name] = module
  }
  project := newMemoryProject("", files)
  inputs := questionInputs{memoryInputs: project.inputs, asked: map[string]int{}}
  loader := newTypeScriptLoaderWithSources(project.root, nil, nil, evidenceInputReader{host: inputs})

  // This name has an answer at once, so nothing behind it is worth a question.
  if got := loader.resolve("src/main.ts", "./all.js"); got != "src/all.ts" {
    t.Errorf("'./all.js' resolves to '%s'", got)
  }
  for question := range inputs.asked {
    if strings.Contains(question, filepath.Join("src", "all.js")) {
      t.Errorf("'./all.js' has a source beside it, and the loader asked: %s", question)
    }
  }

  globs, err := newGlobSet([]string{"**/*.ts"})
  if err != nil {
    t.Fatal(err)
  }
  base := resolvePopulationBase(project.root, "src")
  confined := loader.rootedEntries(base, base.Absolute, globs).loader
  for _, row := range []struct{ specifier, want string }{
    {"./all.js", "src/all.ts"},
    {"./folder.js", "src/folder.js/index.ts"},
    {"./view.jsx", "src/view.jsx/index.tsx"},
    {"./late.mjs", "src/late.mjs/index.d.ts"},
    {"./old.cjs", "src/old.cjs/index.ts"},
    {"./dotted.js", "src/dotted.js.ts"},
    {"./both.js", "src/both.js.ts"},
    {"./source.ts", "src/source.ts/index.ts"},
    {"./absent.js", ""},
  } {
    if got := loader.resolve("src/main.ts", row.specifier); got != row.want {
      t.Errorf("'%s' resolves to '%s', want '%s'", row.specifier, got, row.want)
    }
    if got := confined.resolve("src/main.ts", row.specifier); got != row.want {
      t.Errorf("'%s' below a root resolves to '%s', want '%s'", row.specifier, got, row.want)
    }
  }
  for specifier, want := range map[string]string{
    "chart.js":                "node_modules/chart.js/dist/chart.js.ts",
    "chart.js/dist/chart.mjs": "node_modules/chart.js/dist/chart.mjs.ts",
  } {
    if got := loader.resolve("src/main.ts", specifier); got != want {
      t.Errorf("'%s' resolves to '%s', want '%s'", specifier, got, want)
    }
  }
}
