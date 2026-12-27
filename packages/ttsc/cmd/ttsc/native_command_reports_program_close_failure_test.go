package main

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestNativeCommandReportsProgramCloseFailure verifies that response delivery
// alone cannot certify the snapshot a later stage will read (#3336).
//
//  1. Block the staging file and invoke build and both JSON commands.
//  2. Introduce a type error and require its original status and diagnostic.
//  3. Repair the source and disable publication for the last stage.
//  4. Unblock publication and inspect the next command's saved document.
//
// @evidence contracts/testing.md#behavioral-verification Native dispatch loads a project, writes each response and encounters a real staging error during Program close. Assertions inspect status, both streams and snapshot contents.
// @evidence contracts/testing.md#independent-expectations A directory cannot accept a file write. The invalid assignment requires TS2322. A successful publishing command must record the source it read.
// @evidence contracts/testing.md#distinguishing-cases The same blocked staging path distinguishes a required write from a disabled write. The diagnostic case distinguishes earlier failure from success. The test exercises snapshot errors, not mapper shutdown.
// @evidence contracts/testing.md#execution-ownership This Go unit invokes command.run in process. The test owns its temporary project, snapshot and scoped environment. Each wrapper owns its Program.
func TestNativeCommandReportsProgramCloseFailure(t *testing.T) {
  root, snapshots := t.TempDir(), t.TempDir()
  writeCommandProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"outDir":"dist"},"files":["main.ts"]}`)
  writeCommandProjectFile(t, root, "main.ts", "export const value = 1;\n")
  const empty = `{"version":1,"id":"native","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`
  writeCommandProjectFile(t, snapshots, "inputs.json", empty)
  path := filepath.Join(snapshots, "inputs.json")
  if err := os.Mkdir(path+".next", 0o755); err != nil {
    t.Fatal(err)
  }
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", path)
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "1")
  run := func(name string) (int, string, string) {
    return captureCommand(t, func(c command) int {
      return c.run([]string{name, "--cwd", root})
    })
  }
  for _, name := range []string{"build", "api-compile", "api-transform"} {
    code, out, report := run(name)
    if code != 3 || !strings.Contains(report, "inputs.json.next") {
      t.Errorf("%s: status %d, want 3 for blocked snapshot publication, stderr %q", name, code, report)
    }
    switch name {
    case "build":
      if data, err := os.ReadFile(filepath.Join(root, "dist", "main.js")); err != nil || !bytes.Contains(data, []byte("value")) {
        t.Errorf("build lost its emitted file: %v", err)
      }
    case "api-compile":
      var response apiCompileResult
      if err := json.Unmarshal([]byte(out), &response); err != nil || !strings.Contains(response.Output["dist/main.js"], "value") {
        t.Errorf("api-compile lost its output: %v", err)
      }
    case "api-transform":
      var response apiTransformResult
      if err := json.Unmarshal([]byte(out), &response); err != nil || !strings.Contains(response.TypeScript["main.ts"], "value") {
        t.Errorf("api-transform lost its source: %v", err)
      }
    }
  }

  writeCommandProjectFile(t, root, "main.ts", "export const value: number = 'bad';\n")
  code, out, report := run("api-transform")
  var response apiTransformResult
  if err := json.Unmarshal([]byte(out), &response); err != nil {
    t.Fatal(err)
  }
  if code != 2 || len(response.Diagnostics) != 1 || response.Diagnostics[0].Code != 2322 || !strings.Contains(report, "inputs.json.next") {
    t.Errorf("compiler failure: status %d, diagnostics %+v, stderr %q", code, response.Diagnostics, report)
  }

  const repaired = "export const value = 2;"
  writeCommandProjectFile(t, root, "main.ts", repaired+"\n")
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
  if code, _, report := run("api-transform"); code != 0 || report != "" {
    t.Errorf("disabled publication: status %d, stderr %q", code, report)
  }
  if data, err := os.ReadFile(path); err != nil || string(data) != empty {
    t.Fatalf("failed or disabled publication changed the document: %v", err)
  }
  if err := os.Remove(path + ".next"); err != nil {
    t.Fatal(err)
  }
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "1")
  if code, _, report := run("api-transform"); code != 0 || report != "" {
    t.Fatalf("recovery: status %d, stderr %q", code, report)
  }
  if data, err := os.ReadFile(path); err != nil || !bytes.Contains(data, []byte(repaired)) {
    t.Errorf("published document lacks the repaired source: %v", err)
  }
}
