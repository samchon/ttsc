package paths_test

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestRewriterCachesSpecifierAndOutputResolutions verifies that the rewriter
// decides an alias and an output once for a whole Program.
//
// Many files import the same module. A miss costs the most, because every target
// is tried with every extension, so it has to be kept as well.
//
//  1. Ask for an alias with a source, for one without and for the outputs of a
//     source inside the rootDir and of one outside.
//  2. Take away everything that the answers came from.
//  3. Ask again, and require the same answers.
//
// @evidence contracts/testing.md#behavioral-verification resolveSpec and outputPathForSource run on the rewriter of a loaded Program. The second question can only be answered by what the first one kept.
// @evidence contracts/testing.md#independent-expectations The authored layout and the rootDir src and outDir dist give the source and the output. A pattern covers the missing alias, and no pattern covers a bare name.
// @evidence contracts/testing.md#distinguishing-cases A rewriter that keeps only hits fails at the alias without a source, at the uncovered name or at the source outside the rootDir. After the removal an uncached question panics or finds nothing.
// @evidence contracts/testing.md#execution-ownership This named test/unit entry loads one noLib Program in the shared utility Go process over a t-owned project.
func TestRewriterCachesSpecifierAndOutputResolutions(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, pathsManifest(t))
  root := shared.SeedProject(t, map[string]string{
    "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noLib":true,"types":[],"rootDir":"src","outDir":"dist","paths":{"@app/*":["./missing/*","./src/*"]}},"files":["src/util.ts","other/file.ts"]}`,
    "src/util.ts":   `export const util = 1;`,
    "other/file.ts": `export const other = 2;`,
  })
  prog, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), driver.LoadProgramOptions{SingleThreaded: true, TsgoArgs: []string{}})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load: program=%v diagnostics=%v error=%v", prog != nil, diagnostics, err)
  }
  defer prog.Close()
  sources := map[string]*shimast.SourceFile{}
  for _, file := range prog.TSProgram.SourceFiles() {
    sources[filepath.Base(string(file.FileName()))] = file
  }
  util, outside := sources["util.ts"], sources["file.ts"]
  if util == nil || outside == nil {
    t.Fatalf("the Program holds %v", sources)
  }

  rewriter := pathsNewRewriter(prog)
  ask := func(label string) {
    t.Helper()
    for specifier, want := range map[string]pathsResolvedSpec{
      "@app/util":    {source: util, matched: true},
      "@app/missing": {matched: true},
      "util":         {},
    } {
      if got := pathsResolveSpec(rewriter, specifier); got != want {
        t.Errorf("%s: %s leads to %+v, want %+v", label, specifier, got, want)
      }
    }
    for source, want := range map[*shimast.SourceFile]string{
      util:    filepath.ToSlash(root) + "/dist/util.js",
      outside: "",
    } {
      if got := pathsOutputPathForSource(rewriter, source); got != want {
        t.Errorf("%s: the output of %s is %q, want %q", label, source.FileName(), got, want)
      }
    }
  }
  ask("the first question")
  rewriter.aliases, rewriter.program, rewriter.sourceFiles = nil, nil, nil
  ask("the second question")
}
