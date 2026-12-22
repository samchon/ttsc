package driver_test

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverLoadProgramOutDirOverride Verifies LoadProgramOptions.OutDir
// controls raw emit output even when tsconfig does not specify outDir.
//
// The test observes the default writer path through real output files so the
// option override is checked at the same boundary the command uses.
//
// 1. Load a real project with ForceEmit and an OutDir override.
// 2. Emit through the default writer.
// 3. Assert JavaScript appears under the requested output directory.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram and EmitAllRaw(nil) write code under custom/index.js.
// @evidence contracts/testing.md#independent-expectations The explicit OutDir override supplies the expected path and exports.value identifies code.
// @evidence contracts/testing.md#distinguishing-cases Missing config outDir selects the override; the body does not rule out extra output elsewhere.
// @evidence contracts/testing.md#execution-ownership Go unit TestDriverLoadProgramOutDirOverride is discovered by go test in test/driver and invokes source/shim operations directly. Temporary filesystem inputs do not install a consumer or build a host artifact.
func TestDriverLoadProgramOutDirOverride(t *testing.T) {
  root := t.TempDir()

  // Scenario setup: tsconfig intentionally omits outDir so the only output
  // location should come from LoadProgramOptions.OutDir.
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020"
  },
  "files": ["index.ts"]
}
`)
  writeProjectFile(t, root, "index.ts", `export const value = 1;
`)

  // Emit assertion: nil WriteFile selects driver.DefaultWriteFile, so this also
  // covers the command-side default disk writer path.
  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{
    ForceEmit: true,
    OutDir:    "custom",
  })
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  defer prog.Close()
  if _, emitDiags, err := prog.EmitAllRaw(nil); err != nil || len(emitDiags) != 0 {
    t.Fatalf("EmitAllRaw mismatch: err=%v diagnostics=%#v", err, emitDiags)
  }
  js, err := os.ReadFile(filepath.Join(root, "custom", "index.js"))
  if err != nil {
    t.Fatal(err)
  }
  if !strings.Contains(string(js), "exports.value") {
    t.Fatalf("override output missing JavaScript body:\n%s", js)
  }
}
