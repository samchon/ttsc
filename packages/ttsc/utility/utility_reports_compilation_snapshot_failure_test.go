package utility

import (
  "bytes"
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestUtilityReportsCompilationSnapshotFailure verifies that the next stage
// cannot receive a successful status for an unpublished snapshot (#3326).
//
//  1. Block the staging file with a directory and run check, build and transform.
//  2. Add a type error and require both diagnostics with the project status.
//  3. Disable publication for a final stage, then require it in the same host.
//  4. Unblock the write and verify the delta from the last successful answer
//     and the source saved for the next stage.
//
// @evidence contracts/testing.md#behavioral-verification Real utility commands and the resident request handler encounter a failed native write. The test reads stderr, status, generation, write count and the document itself.
// @evidence contracts/testing.md#independent-expectations A directory cannot accept a file write. The authored assignment requires TS2322 and the repaired source must reach the document before another stage runs.
// @evidence contracts/testing.md#distinguishing-cases The same blocked path allows a final stage and rejects a publishing stage. A prior project error keeps status 2. Removing the directory permits one write and a fresh generation.
// @evidence contracts/testing.md#execution-ownership This in-process Go unit owns a temporary project and snapshot, scopes environment changes to the test and closes its resident host.
func TestUtilityReportsCompilationSnapshotFailure(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "main.ts")
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"outDir":"dist"},"files":["main.ts"]}`)
  writeCheckServeFile(t, source, "export const value = 1;\n")
  args := []string{"--cwd", root}
  path := filepath.Join(t.TempDir(), "inputs.json")
  const empty = `{"version":1,"id":"blocked","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`
  writeCheckServeFile(t, path, empty)
  if err := os.Mkdir(path+".next", 0o755); err != nil {
    t.Fatal(err)
  }
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", path)
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "1")
  for _, command := range []struct {
    name string
    run  func([]string, io.Writer, io.Writer) int
  }{
    {"check", RunCheckWithIO},
    {"build", RunBuildWithIO},
    {"transform", RunTransformWithIO},
  } {
    var stderr bytes.Buffer
    status := command.run(args, io.Discard, &stderr)
    if status != 3 || !strings.Contains(stderr.String(), "inputs.json.next") {
      t.Errorf("%s: status %d, want 3 for blocked snapshot publication, stderr %q", command.name, status, stderr.String())
    }
  }

  writeCheckServeFile(t, source, "export const value: number = 'bad';\n")
  var stderr bytes.Buffer
  status := RunCheckWithIO(args, io.Discard, &stderr)
  if status != 2 || !strings.Contains(stderr.String(), "TS2322") || !strings.Contains(stderr.String(), "inputs.json.next") {
    t.Errorf("failed check lost a diagnostic or changed status: %d %q", status, stderr.String())
  }

  writeCheckServeFile(t, source, "export const value = 1;\n")
  state := &transformServeState{}
  defer state.close()
  publish := false
  request := transformServeRequest{Nonce: "last", Args: args, PublishSnapshot: &publish}
  last, diagnostics := askTransformServe(t, state, request)
  if last.Status != 0 || last.Generation == "" || last.Telemetry == nil || last.Telemetry.SnapshotWrites != 0 || diagnostics != "" {
    t.Fatalf("disabled publication: %+v %q", last, diagnostics)
  }
  const edited = "export const value = 2;"
  writeCheckServeFile(t, source, edited+"\n")
  publish = true
  request.Nonce, request.Generation, request.Complete = "blocked", last.Generation, true
  request.Changed = []string{source}
  failed, diagnostics := askTransformServe(t, state, request)
  if failed.Status != 3 || failed.Generation != "" || failed.Telemetry == nil || failed.Telemetry.SnapshotWrites != 0 || !strings.Contains(diagnostics, "inputs.json.next") {
    t.Errorf("blocked publication: %+v %q", failed, diagnostics)
  }
  if data, err := os.ReadFile(path); err != nil || string(data) != empty {
    t.Fatalf("failed or disabled publication changed the document: %v", err)
  }

  if err := os.Remove(path + ".next"); err != nil {
    t.Fatal(err)
  }
  request.Nonce = "recovered"
  recovered, diagnostics := askTransformServe(t, state, request)
  if recovered.Status != 0 || recovered.Generation == "" || recovered.Generation == last.Generation ||
    recovered.Telemetry == nil || recovered.Telemetry.SnapshotWrites != 1 || diagnostics != "" {
    t.Fatalf("recovered publication: %+v %q", recovered, diagnostics)
  }
  var result transformResult
  if err := json.Unmarshal([]byte(recovered.Stdout), &result); err != nil || result.Delta == nil ||
    result.Delta.Base != last.Generation || strings.TrimSpace(result.TypeScript["main.ts"]) != edited {
    t.Fatalf("recovery lost the edit from the last delivered answer: %s", recovered.Stdout)
  }
  if data, err := os.ReadFile(path); err != nil || !bytes.Contains(data, []byte(edited)) {
    t.Fatalf("recovered document lacks the edited source: %v", err)
  }
}
