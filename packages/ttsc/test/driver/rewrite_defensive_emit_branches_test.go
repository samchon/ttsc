package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestRewriteDefensiveEmitBranches Verifies emit accepts absent inputs.
//
// A command host passes on whatever it holds. An absent Program must be an
// error rather than a panic, and an absent rewrite set or writer has a meaning
// of its own.
//
//  1. Emit through a nil Program with each emit operation.
//  2. Emit a project without rewrites and without a writer.
//  3. Require its script on disk, with the call as it was.
//
// @evidence contracts/testing.md#behavioral-verification EmitAll, EmitFile and EmitAllRaw refuse a nil Program; EmitAll without rewrites or a writer puts the script on disk.
// @evidence contracts/testing.md#independent-expectations The authored call is not registered, so the script must keep it and carry no marker.
// @evidence contracts/testing.md#distinguishing-cases Nil receiver, nil rewrite set and nil writer; registered rewrites through the disk writer are held by the import-alias cases.
// @evidence contracts/testing.md#execution-ownership This Go unit loads one Program over a temporary project in process.
func TestRewriteDefensiveEmitBranches(t *testing.T) {
  var absent *driver.Program
  if _, _, err := absent.EmitAllRaw(nil); err == nil {
    t.Error("nil raw emit should fail")
  }
  if _, _, err := absent.EmitAll(nil, nil); err == nil {
    t.Error("nil emit should fail")
  }
  if _, _, err := absent.EmitFile(nil, nil, nil); err == nil {
    t.Error("nil targeted emit should fail")
  }

  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin"
  },
  "files": ["index.ts"]
}
`)
  writeProjectFile(t, root, "index.ts", `declare const plugin: { make(input: string): string };
export const value = plugin.make("input");
`)
  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  defer prog.Close()
  if _, emitDiags, err := prog.EmitAll(nil, nil); err != nil || len(emitDiags) != 0 {
    t.Fatalf("nil rewrite emit mismatch: diags=%#v err=%v", emitDiags, err)
  }
  js := readFileForTest(t, filepath.Join(root, "bin", "index.js"))
  if !strings.Contains(js, `exports.value = plugin.make("input");`) || strings.Contains(js, driver.RewriteSentinel) {
    t.Fatalf("an emit without rewrites changed the script:\n%s", js)
  }
}
