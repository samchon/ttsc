package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverEmitRewritesOnlyTheOutputOfItsSource Verifies a registered rewrite
// patches the output its source compiles to, and no other output.
//
// Folders of a project often hold an `index.ts` each. An output matched by the
// end of its name takes one folder's index for another's, and then the emit
// fails because the plugin's call is not there.
//
//  1. Load two `index.ts` files, and register a rewrite of the outer one.
//  2. Emit the inner one alone, and require its script without the marker.
//  3. Emit both, and require the replacement in the outer script only, not in
//     its map.
//
// @evidence contracts/testing.md#behavioral-verification EmitFile and EmitAll write the scripts of a loaded Program, and each script's text is checked.
// @evidence contracts/testing.md#independent-expectations The authored inner source holds no plugin call, so nothing in its script may change; the outer replacement is a literal of this case.
// @evidence contracts/testing.md#distinguishing-cases Two sources share a base name in different folders, and only one has a registered rewrite. Its map shares the script's name up to the last extension.
// @evidence contracts/testing.md#execution-ownership This Go unit loads one Program over a temporary project in process and captures the writes in memory.
func TestDriverEmitRewritesOnlyTheOutputOfItsSource(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "rootDir": "src",
    "outDir": "bin",
    "sourceMap": true,
    "strict": true
  },
  "files": ["src/deep/index.ts", "src/index.ts"]
}
`)
  writeProjectFile(t, root, "src/deep/index.ts", `export const inner = "inner";
`)
  writeProjectFile(t, root, "src/index.ts", `declare const plugin: { make(): string };
export const outer = plugin.make();
`)
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: diagnostics=%#v err=%v", diagnostics, err)
  }
  defer program.Close()
  inner := program.SourceFile(filepath.Join(root, "src", "deep", "index.ts"))
  outer := program.SourceFile(filepath.Join(root, "src", "index.ts"))
  if inner == nil || outer == nil {
    t.Fatal("SourceFile did not find both sources")
  }
  rewrites := driver.NewRewriteSet()
  rewrites.Add(driver.Rewrite{File: outer, RootName: "plugin", Method: "make", Replacement: `"replaced"`, ConsumeParens: true})

  emitted := map[string]string{}
  write := func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    folder := filepath.Base(filepath.Dir(string(name)))
    if filepath.Ext(string(name)) == ".map" {
      folder += " map"
    }
    emitted[folder] = text
    return nil
  }
  requireInner := func() {
    t.Helper()
    if text := emitted["deep"]; !strings.Contains(text, `exports.inner = "inner";`) || strings.Contains(text, driver.RewriteSentinel) {
      t.Fatalf("the inner script is not the compiler's own:\n%s", text)
    }
  }
  if _, diagnostics, err = program.EmitFile(rewrites, inner, write); err != nil || len(diagnostics) != 0 {
    t.Fatalf("inner emit: diagnostics=%#v err=%v", diagnostics, err)
  }
  requireInner()
  if _, diagnostics, err = program.EmitAll(rewrites, write); err != nil || len(diagnostics) != 0 {
    t.Fatalf("whole emit: diagnostics=%#v err=%v", diagnostics, err)
  }
  requireInner()
  if text := emitted["bin"]; !strings.Contains(text, driver.RewriteSentinel) || !strings.Contains(text, `exports.outer = "replaced";`) {
    t.Fatalf("the outer script was not rewritten:\n%s", text)
  }
  if text := emitted["bin map"]; !strings.HasPrefix(text, "{") || strings.Contains(text, driver.RewriteSentinel) || strings.Contains(text, "replaced") {
    t.Fatalf("the outer map is not the compiler's own:\n%s", text)
  }
}
