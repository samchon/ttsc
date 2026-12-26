package driver_test

import (
  "encoding/json"
  "os"
  "path/filepath"
  "sort"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitIncrementalReusesUnaffectedFiles Verifies driver.Program.EmitIncremental
// checks and emits only the files upstream marks affected relative to a
// previously serialized build-info payload, and falls back to full emit when
// build information is corrupt.
//
//  1. Load a multi-file project with incremental build info configured and run
//     a cold EmitIncremental pass. Capture JS files and round-trip the build
//     information as a JSON object, as a host does when relocating paths.
//  2. Edit a private implementation in one leaf file and run EmitIncremental
//     seeded with the saved build info; require only 1 checked file and 1 JS emit.
//     Require every file again when a plugin may change trees.
//  3. Edit an exported enum and require the model and consumer to emit.
//  4. Corrupt the build info bytes and confirm EmitIncremental falls back to
//     checking and emitting every file.
//
// @evidence contracts/testing.md#behavioral-verification Runs driver.LoadProgram and Program.EmitIncremental directly over a real temporary project and counts actual WriteFile JavaScript outputs and returned checked file counts.
// @evidence contracts/testing.md#independent-expectations Expected emitted JS sets (all 3 files cold, only leaf.js on a leaf edit, all 3 files on corrupt build info) and checked file counts follow directly from the authored module graph.
// @evidence contracts/testing.md#distinguishing-cases Contrasts cold emit, private leaf edit, exported type edit affecting an importer, and corrupt build-info fallback.
// @evidence contracts/testing.md#execution-ownership Owns its temporary project directory and closes each loaded Program cleanly in-process.
func TestEmitIncrementalReusesUnaffectedFiles(t *testing.T) {
  root := t.TempDir()
  outDir := filepath.Join(root, "dist")
  buildInfoFile := filepath.Join(outDir, ".ttsc.tsbuildinfo")
  write := func(name, body string) {
    t.Helper()
    full := filepath.Join(root, name)
    if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  write("tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"es2022","module":"commonjs","rootDir":"src","types":[]},"include":["src"]}`)
  write("src/model.ts", "export const enum Kind { A = 1 }\nexport interface Shape { value: number; }\n")
  write("src/consumer.ts", "import { Kind, type Shape } from './model';\nimport { leaf } from './leaf';\nexport const item: Shape = { value: Kind.A };\nexport const leafValue = leaf();\n")
  write("src/leaf.ts", "export function leaf(): number { return 1; }\n")

  run := func(step string, seed []byte, plugins ...any) (jsFiles []string, checked int, nextBuildInfo []byte, diags []driver.Diagnostic) {
    t.Helper()
    prog, parseDiags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{
      ForceEmit:     true,
      LinkedPlugins: linkedPlugins(plugins...),
      TsgoArgs: []string{
        "--incremental", "true",
        "--outDir", outDir,
        "--tsBuildInfoFile", buildInfoFile,
      },
    })
    if err != nil || len(parseDiags) != 0 || prog == nil {
      t.Fatalf("%s: load: err=%v diags=%v", step, err, parseDiags)
    }
    defer prog.Close()
    wf := shimcompiler.WriteFile(func(fileName shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      name := string(fileName)
      if strings.HasSuffix(name, ".tsbuildinfo") {
        nextBuildInfo = []byte(text)
        return nil
      }
      if strings.HasSuffix(name, ".js") {
        jsFiles = append(jsFiles, filepath.Base(name))
      }
      return nil
    })
    _, diags, checked, err = prog.EmitIncremental(seed, wf)
    if err != nil {
      t.Fatalf("%s: EmitIncremental: %v", step, err)
    }
    sort.Strings(jsFiles)
    return jsFiles, checked, nextBuildInfo, diags
  }

  // 1. Cold emit: all 3 JS files emitted, buildInfo written.
  coldJS, coldChecked, bi1, diags := run("cold", nil)
  if len(diags) != 0 {
    t.Fatalf("cold diagnostics: %v", diags)
  }
  if len(coldJS) != 3 || len(bi1) == 0 || coldChecked < 3 {
    t.Fatalf("cold expected 3 JS files & buildInfo, got js=%v checked=%d biLen=%d", coldJS, coldChecked, len(bi1))
  }
  var document map[string]json.RawMessage
  if err := json.Unmarshal(bi1, &document); err != nil || document["fileNames"] == nil {
    t.Fatalf("expected a build information object with file names, got %s (error %v)", bi1, err)
  }
  seed, err := json.Marshal(document)
  if err != nil {
    t.Fatal(err)
  }

  // 2. Private leaf edit: only leaf.js emitted and 1 file checked.
  write("src/leaf.ts", "export function leaf(): number { return 2; }\n")
  leafJS, leafChecked, bi2, diags := run("leaf-edit", seed)
  if len(diags) != 0 {
    t.Fatalf("leaf-edit diagnostics: %v", diags)
  }
  if len(leafJS) != 1 || leafJS[0] != "leaf.js" || leafChecked != 1 {
    t.Fatalf("leaf edit expected [leaf.js] checked=1, got js=%v checked=%d", leafJS, leafChecked)
  }
  if len(bi2) == 0 {
    t.Fatal("leaf edit produced no updated buildInfo")
  }

  // A plugin that may change trees makes the record of the source text useless.
  changedJS, changedChecked, _, diags := run("changing plugin", bi2, sharedFilesMutatingProbe{})
  if len(diags) != 0 || len(changedJS) != 3 || changedChecked != coldChecked {
    t.Fatalf("a tree-changing plugin expected 3 JS files & checked=%d, got js=%v checked=%d diagnostics=%v", coldChecked, changedJS, changedChecked, diags)
  }

  // 3. Exported const enum change in model.ts re-emits model.js and consumer.js (not leaf.js).
  write("src/model.ts", "export const enum Kind { A = 99 }\nexport interface Shape { value: number; }\n")
  enumJS, enumChecked, _, diags := run("enum-edit", bi2)
  if len(diags) != 0 {
    t.Fatalf("enum-edit diagnostics: %v", diags)
  }
  if len(enumJS) != 2 || enumJS[0] != "consumer.js" || enumJS[1] != "model.js" || enumChecked != 2 {
    t.Fatalf("const enum edit expected [consumer.js model.js] checked=2, got js=%v checked=%d", enumJS, enumChecked)
  }

  // 4. Corrupt buildInfo falls back to full check and emit.
  corruptJS, corruptChecked, _, diags := run("corrupt", []byte("{corrupt"))
  if len(diags) != 0 {
    t.Fatalf("corrupt diagnostics: %v", diags)
  }
  if len(corruptJS) != 3 || corruptChecked != coldChecked {
    t.Fatalf("corrupt buildInfo expected 3 JS files & checked=%d, got js=%v checked=%d", coldChecked, corruptJS, corruptChecked)
  }
}
