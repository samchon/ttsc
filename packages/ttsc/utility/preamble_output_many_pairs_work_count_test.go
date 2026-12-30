package utility

import (
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestPreambleOutputManyPairsWorkCount verifies that newPreambleOutputWriter
// pairs external source maps with their carriers cleanly across many files in
// map-before-carrier order, overwrites duplicate pre-carrier map writes
// idempotently, and rejects undelivered maps in finish().
//
//  1. Load a minimal real Program with sourceMap enabled and 12 TypeScript
//     source files plus a source preamble comment.
//  2. Emit all 12 .js.map files BEFORE their .js carriers (including one
//     duplicate map write before its carrier), then emit all 12 .js carriers.
//  3. Require finish() to succeed and every written .js.map to hold the shifted
//     mappings of the final map write.
//  4. Emit one map without its carrier on a second writer and require finish()
//     to report 1 undelivered source map.
//
// @evidence contracts/testing.md#behavioral-verification Runs newPreambleOutputWriter over a real multi-file Program emitting external source maps before their JS carriers.
// @evidence contracts/testing.md#independent-expectations Expected shifted mapping string ";AAAA", preamble prefix, and undelivered map error come directly from the preamble pairing contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes map-before-carrier flushing, duplicate pre-carrier map overwrite, and undelivered orphan map rejection.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir and one in-process Program with no subprocesses.
func TestPreambleOutputManyPairsWorkCount(t *testing.T) {
  t.Parallel()
  dir := t.TempDir()
  srcDir := filepath.Join(dir, "src")
  if err := os.MkdirAll(srcDir, 0o755); err != nil {
    t.Fatal(err)
  }
  tsconfig := `{"compilerOptions":{"strict":true,"target":"es2022","module":"esnext","outDir":"dist","sourceMap":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(tsconfig), 0o600); err != nil {
    t.Fatal(err)
  }
  const count = 12
  for i := 0; i < count; i++ {
    name := fmt.Sprintf("m%02d.ts", i)
    if err := os.WriteFile(filepath.Join(srcDir, name), []byte(fmt.Sprintf("export const v%d = %d;\n", i, i)), 0o600); err != nil {
      t.Fatal(err)
    }
  }
  prog, _, err := driver.LoadProgram(dir, filepath.Join(dir, "tsconfig.json"), driver.LoadProgramOptions{
    SourcePreamble: "// banner\n",
    ForceEmit:      true,
  })
  if err != nil {
    t.Fatal(err)
  }
  defer prog.Close()

  type pair struct {
    js      shimtspath.RootedFilePath
    mapPath shimtspath.RootedFilePath
  }
  var emitted []pair
  for _, source := range shimcompiler.SourceFilesToEmit(prog.TSProgram) {
    paths := shimcompiler.OutputPathsFor(source, prog.TSProgram.Options(), prog.TSProgram)
    if paths.JsFilePath() != "" && paths.SourceMapFilePath() != "" {
      emitted = append(emitted, pair{js: paths.JsFilePath(), mapPath: paths.SourceMapFilePath()})
    }
  }
  if len(emitted) != count {
    t.Fatalf("expected %d emittable pairs, got %d", count, len(emitted))
  }

  writer, finish := newPreambleOutputWriter(prog)
  const rawMap = `{"version":3,"file":"m.js","sources":["../src/m.ts"],"names":[],"mappings":"AAAA"}`
  const updatedMap = `{"version":3,"file":"m.js","sources":["../src/m.ts"],"names":[],"mappings":"CAAC"}`

  // Write all maps first (native emit order), overwriting pair 0 twice.
  for i, p := range emitted {
    if err := writer(p.mapPath, rawMap, nil); err != nil {
      t.Fatalf("write map %d failed: %v", i, err)
    }
    if i == 0 {
      if err := writer(p.mapPath, updatedMap, nil); err != nil {
        t.Fatalf("overwrite map 0 failed: %v", err)
      }
    }
  }
  // Now emit all carriers; each should flush its paired map in O(1).
  for i, p := range emitted {
    if err := writer(p.js, fmt.Sprintf("export const v%d = %d;\n", i, i), nil); err != nil {
      t.Fatalf("write carrier %d failed: %v", i, err)
    }
  }
  if err := finish(); err != nil {
    t.Fatalf("finish failed: %v", err)
  }

  got0, err := os.ReadFile(string(emitted[0].mapPath))
  if err != nil {
    t.Fatal(err)
  }
  if !strings.Contains(string(got0), `"mappings":";CAAC"`) {
    t.Fatalf("map 0 did not reflect overwritten shifted mapping: %s", string(got0))
  }
  gotLast, err := os.ReadFile(string(emitted[count-1].mapPath))
  if err != nil {
    t.Fatal(err)
  }
  if !strings.Contains(string(gotLast), `"mappings":";AAAA"`) {
    t.Fatalf("last map did not shift: %s", string(gotLast))
  }

  // Verify undelivered paired map is rejected by finish().
  writer2, finish2 := newPreambleOutputWriter(prog)
  if err := writer2(emitted[0].mapPath, rawMap, nil); err != nil {
    t.Fatal(err)
  }
  if err := finish2(); err == nil || !strings.Contains(err.Error(), "1 source maps have no emitted carrier") {
    t.Fatalf("expected undelivered map error, got: %v", err)
  }
}
