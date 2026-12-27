package utility

import (
  "bytes"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestResidentStreamsRefuseInvocationSnapshots verifies that a stream without
// per-request snapshot ownership cannot answer from a frozen document (#3564).
//
//  1. Block publication of a valid document and start each stream with it.
//  2. Require a startup diagnostic before a reply, with or without publication.
//  3. Remove the snapshot channel and require the same requests to succeed.
//
// @evidence contracts/testing.md#behavioral-verification The three resident loops read an in-memory request stream over a temporary project. The unit observes exit status, protocol output and diagnostics.
// @evidence contracts/testing.md#independent-expectations A stream without an invocation boundary must refuse the document before answering. The valid project otherwise admits a file lookup and both watch commands.
// @evidence contracts/testing.md#distinguishing-cases Disabling publication still freezes reads. Ordinary and mutating checks share the boundary. TestUtilityReportsCompilationSnapshotFailure covers the per-request transform protocol.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its files, streams, linked plugin and scoped environment. Each host returns at startup or EOF.
func TestResidentStreamsRefuseInvocationSnapshots(t *testing.T) {
  root := t.TempDir()
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"outDir":"dist"},"files":["main.ts"]}`)
  writeCheckServeFile(t, filepath.Join(root, "main.ts"), "export const value = 1;\n")
  path := filepath.Join(t.TempDir(), "inputs.json")
  writeCheckServeFile(t, path, `{"version":1,"id":"blocked","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
  if err := os.Mkdir(path+".next", 0o755); err != nil {
    t.Fatal(err)
  }
  for _, test := range []struct {
    command  string
    mutating bool
  }{
    {"serve", false}, {"check-serve", false}, {"check-serve", true}, {"build-serve", false},
  } {
    args := []string{"--cwd", root}
    var linked []any
    if test.mutating {
      args = append(args, "--plugins-json", `[{"name":"probe","stage":"transform"}]`)
      linked = []any{&serveObservationProbe{}}
    }
    for _, publish := range []string{"1", "0", ""} {
      snapshot := path
      if publish == "" {
        snapshot = ""
      }
      t.Setenv("TTSC_COMPILATION_SNAPSHOT", snapshot)
      t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", publish)
      var out, stderr bytes.Buffer
      var status int
      if test.command == "serve" {
        status = serveSources(strings.NewReader(`{"file":"main.ts"}`), &out, &stderr, args, linked, newAnswerMemory())
      } else {
        status = serveChecks(test.command, strings.NewReader("{}"), &out, &stderr, args, linked, newAnswerMemory())
      }
      if snapshot != "" {
        if status != 2 || out.Len() != 0 || !strings.Contains(stderr.String(), "TTSC_COMPILATION_SNAPSHOT") {
          t.Errorf("resident stream accepted an invocation snapshot: %+v publish=%q status=%d out=%q stderr=%q", test, publish, status, out.String(), stderr.String())
        }
      } else if status != 0 || stderr.Len() != 0 ||
        !strings.Contains(out.String(), `"status":0`) && !strings.Contains(out.String(), `"found":true`) {
        t.Errorf("ordinary stream failed: %+v status=%d out=%q stderr=%q", test, status, out.String(), stderr.String())
      }
    }
  }
}
