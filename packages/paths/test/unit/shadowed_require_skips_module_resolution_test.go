package paths_test

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestShadowedRequireSkipsModuleResolution verifies that resident projection
// checks whether a `require` call names the CommonJS module loader before
// performing alias and module resolution, and guards nil/boundary helper inputs.
//
//  1. Seed a project whose source shadows `require` locally and calls
//     `require("@/lazy")` for an alias target outside the Program.
//  2. Run `rewriter.project` on that file and assert that `modules.required`
//     records zero compiler module-resolution calls and the tree stays unchanged.
//  3. Exercise nil-file walk, nil/empty call checks, root path normalization,
//     and trailing-slash lookup boundaries.
//
// @evidence contracts/testing.md#behavioral-verification Loads a real noLib Program and invokes rewriter.project over a shadowed require call, asserting both unchanged AST identity and zero entries populated in modules.required.
// @evidence contracts/testing.md#independent-expectations Local function require(id: string) is not an ambient CommonJS loader under TypeScript scoping rules, so it must never trigger module resolution or AST rewriting; root "/" stays "/" and nil inputs return empty results.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes a locally shadowed require of an uncompiled alias target (zero module resolutions, unchanged tree) from nil-file, nil-call, root-path, and trailing-slash lookup edges.
// @evidence contracts/testing.md#execution-ownership In-process Go unit test over a t.TempDir noLib Program; no subprocess, plugin binary, or host launcher runs.
func TestShadowedRequireSkipsModuleResolution(t *testing.T) {
  root := shared.SeedProject(t, map[string]string{
    "tsconfig.json":   `{"compilerOptions":{"target":"ES2022","module":"CommonJS","moduleResolution":"Bundler","noLib":true,"types":[],"paths":{"@/*":["./src/lib/*"]},"outDir":"dist","rootDir":"src"},"files":["src/shadowed.ts"]}`,
    "src/lib/lazy.ts": `export const lazy = 1;`,
    "src/shadowed.ts": `function require(id: string) { return id; }
declare const dynamicName: string;
export const loaded = [require("@/lazy"), require("node:fs"), require("./lib/lazy"), require(dynamicName)];
`,
  })
  program, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), driver.LoadProgramOptions{ForceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || program == nil {
    t.Fatalf("load: program=%v diagnostics=%v err=%v", program != nil, diagnostics, err)
  }
  t.Cleanup(func() { _ = program.Close() })

  rewriter := pathsNewRewriter(program)
  if rewriter == nil {
    t.Fatal("expected non-nil rewriter")
  }
  file := program.SourceFile(filepath.Join(root, "src", "shadowed.ts"))
  if file == nil {
    t.Fatal("missing shadowed.ts")
  }
  held := pathsProjection{specifiers: pathsModuleSpecifiers(file), tree: file}
  if len(held.specifiers) != 2 || held.specifiers[0].loader == nil {
    t.Fatalf("expected 2 non-relative require specifiers, got %#v", held.specifiers)
  }

  projected := pathsProject(rewriter, file, held)
  if projected.tree != file || len(projected.rewrites) != 0 {
    t.Fatalf("shadowed require must not rewrite tree: rewrites=%#v", projected.rewrites)
  }
  if count := len(rewriter.modules.required); count != 0 {
    t.Fatalf("shadowed require triggered %d compiler module resolutions, want 0", count)
  }
  // Non-alias require("node:fs") must be rejected by the cheap paths-table
  // lookup before consulting isModuleLoader / checker, so its miss is cached
  // in resolvedSpecs even when checker is nil.
  unchecked := pathsNewRewriter(program)
  unchecked.checker = nil
  pathsProject(unchecked, file, held)
  if spec, cached := unchecked.resolvedSpecs["node:fs"]; !cached || spec.matched {
    t.Fatalf("non-alias require bypassed paths-table pre-check: cached=%t spec=%+v", cached, spec)
  }
  if _, cached := unchecked.resolvedSpecs["./lib/lazy"]; cached {
    t.Fatal("relative require should never enter resolvedSpecs")
  }

  // Exercise nil and root/trailing-slash boundary helpers.
  called := false
  pathsWalkModuleSpecifiers(nil, func(_, _ *shimast.Node) { called = true })
  if called {
    t.Fatal("nil source file walk must not report specifiers")
  }
  if loader, ok := pathsModuleSpecifierCall(nil); loader != nil || ok {
    t.Fatalf("nil call = (%v, %v), want (nil, false)", loader, ok)
  }
  if loader, ok := pathsModuleSpecifierCall(&shimast.CallExpression{}); loader != nil || ok {
    t.Fatalf("empty call = (%v, %v), want (nil, false)", loader, ok)
  }
  if got := pathsNormalizePath("/"); got != "/" {
    t.Fatalf("normalizePath(\"/\") = %q, want \"/\"", got)
  }
  if source, sure := pathsLookupSource(rewriter, filepath.ToSlash(filepath.Join(root, "src", "lib"))+"/"); source != nil || sure {
    t.Fatalf("trailing-slash directory without index = (%v, %v), want (nil, false)", source, sure)
  }
}
