package linthost

import (
  "bytes"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestCheckIncrementalBodyEditsKeepInternalDeclarationSignatures verifies the
// build information of a one-shot check records declaration signatures with
// their @internal members under stripInternal, so the next invocation rechecks
// only the files whose bodies changed.
//
// Upstream's parallel work group starts each queued function at once. The
// signatures completed before writing build information were queued before
// stripInternal was lifted, so a worker that started early stored a
// declaration without its @internal members, and the next invocation took a
// body edit for a declaration change that rechecked the importers.
//
//  1. Run a cold check over files that each export an @internal constant and
//     a function, and an importer of each, with stripInternal on.
//  2. Change every function's body, keeping each declaration, and check again.
//  3. Require each invocation to check only the edited files.
//
// @evidence contracts/testing.md#behavioral-verification RunCheckWithIO runs separate invocations that share only the incremental directory, and its observations report the checked files.
// @evidence contracts/testing.md#independent-expectations A body edit keeps every declaration, so the edited files alone are checked.
// @evidence contracts/testing.md#distinguishing-cases Every edited file has an @internal export the stripped declaration omits, so a signature recorded without it differs.
// @evidence contracts/testing.md#execution-ownership Temporary project and incremental directories with buffered IO, in process.
func TestCheckIncrementalBodyEditsKeepInternalDeclarationSignatures(t *testing.T) {
  runBesideOthers(t)
  const count = 64
  root := t.TempDir()
  incremental := t.TempDir()
  write := func(name, text string) {
    t.Helper()
    if err := os.MkdirAll(filepath.Dir(filepath.Join(root, name)), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  source := func(index, body int) string {
    return fmt.Sprintf("/** @internal */\nexport const hidden%d = 1;\nexport function value%d(): number { return %d; }\n", index, index, body)
  }
  write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":true,"noEmit":true,"stripInternal":true,"types":[]},"include":["src"]}`)
  write("lint.config.json", `{"rules":{"no-var":"error"}}`)
  for index := range count {
    write(fmt.Sprintf("src/value%d.ts", index), source(index, 0))
    write(fmt.Sprintf("src/reader%d.ts", index), fmt.Sprintf("import { value%d } from \"./value%d\";\nexport const read%d: number = value%d();\n", index, index, index, index))
  }
  check := func(step string) int {
    t.Helper()
    observations := filepath.Join(t.TempDir(), "observations.json")
    var stdout, stderr bytes.Buffer
    if status := RunCheckWithIO([]string{
      "--cwd=" + root,
      "--tsconfig=tsconfig.json",
      "--plugins-json=" + lintManifestWithConfig(t, map[string]any{"configFile": "./lint.config.json"}),
      "--check-observations-json=" + observations,
      "--check-incremental-dir=" + incremental,
    }, &stdout, &stderr); status != 0 {
      t.Fatalf("%s: status %d: %s", step, status, stderr.String())
    }
    raw, err := os.ReadFile(observations)
    if err != nil {
      t.Fatalf("%s: %v", step, err)
    }
    var observed struct {
      CheckedFiles int `json:"checkedFiles"`
    }
    if err := json.Unmarshal(raw, &observed); err != nil {
      t.Fatalf("%s: %v", step, err)
    }
    return observed.CheckedFiles
  }
  if checked := check("cold"); checked < 2*count {
    t.Fatalf("cold check checked %d files", checked)
  }
  for body := 1; body <= 4; body++ {
    for index := range count {
      write(fmt.Sprintf("src/value%d.ts", index), source(index, body))
    }
    if checked := check(fmt.Sprintf("body %d", body)); checked != count {
      t.Fatalf("body %d checked %d files, want the %d edited ones", body, checked, count)
    }
  }
}
