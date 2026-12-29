package utility

import (
  "bytes"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestProcessEntriesAnswerWithTheStatus verifies the statuses that a linked host
// process ends with.
//
// A host passes its arguments to an exported entry and exits with the answer. The
// launcher reuses emitted files only with their provenance, so a build whose
// hook failed must not leave a record.
//
//  1. Check and build a valid project through the entries, and refuse arguments
//     through each of them.
//  2. Build with a provenance path, once with a hook that succeeds and once with
//     one that fails. Only the first may write the record and the output.
//  3. Transform the project on one worker and on several, and compare the bytes.
//
// @evidence contracts/testing.md#behavioral-verification The exported entries and their stream variants load, build and transform a real project.
// @evidence contracts/testing.md#independent-expectations The documented statuses are 0, 2 for refused arguments and 3 for a failed emit. Both transforms must answer the same bytes.
// @evidence contracts/testing.md#distinguishing-cases Accepted and refused arguments, a working and a failing hook, and one and several workers.
// @evidence contracts/testing.md#execution-ownership The unit compiles one temporary project in its process. The refused arguments are reported on the error stream of the process.
func TestProcessEntriesAnswerWithTheStatus(t *testing.T) {
  root := t.TempDir()
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"outDir":"dist"},"files":["a.ts","b.ts"]}`)
  writeCheckServeFile(t, filepath.Join(root, "a.ts"), "export const a =   1;\n")
  writeCheckServeFile(t, filepath.Join(root, "b.ts"), "export const b =   2;\n")
  valid, refused := []string{"--cwd", root}, []string{"--cwd", root, "--tsgo-args", "{"}
  for name, entry := range map[string]func([]string) int{"check": RunCheck, "build": RunBuild, "transform": RunTransform} {
    if status := entry(refused); status != 2 {
      t.Errorf("%s ended with %d for arguments it refuses", name, status)
    }
    // An accepted transform would print its envelope into the output of the run.
    if name == "transform" {
      continue
    }
    if status := entry(valid); status != 0 {
      t.Errorf("%s ended with %d for a valid project", name, status)
    }
  }

  record, output := filepath.Join(root, "record", "provenance.json"), filepath.Join(root, "emitted")
  if err := os.Mkdir(filepath.Dir(record), 0o755); err != nil {
    t.Fatal(err)
  }
  build := append(valid[:2:2], "--emit", "--outDir", output, "--emit-provenance-json", record, "--plugins-json", `[{"name":"probe","stage":"transform"}]`)
  for _, failure := range []error{errors.New("probe failed"), nil} {
    var out, report bytes.Buffer
    status := runBuild(build, []any{&serveObservationProbe{failure: failure}}, &out, &report)
    _, recorded := os.Stat(record)
    _, written := os.Stat(filepath.Join(output, "a.js"))
    if failure == nil {
      if status != 0 || recorded != nil || written != nil {
        t.Errorf("a build ended with %d, %q, record %v and output %v", status, &report, recorded, written)
      }
    } else if status != 3 || !strings.Contains(report.String(), "ttsc utility: provenance failed: probe failed") || !os.IsNotExist(recorded) || !os.IsNotExist(written) {
      t.Errorf("a failed hook ended with %d, %q, record %v and output %v", status, &report, recorded, written)
    }
  }

  var envelopes [2]bytes.Buffer
  for index, args := range [][]string{valid, append(valid[:2:2], "--singleThreaded")} {
    var report bytes.Buffer
    if status := runTransform(args, []any{}, &envelopes[index], &report); status != 0 || report.Len() != 0 {
      t.Errorf("transform %q ended with %d, %q", args, status, &report)
    }
  }
  if !bytes.Contains(envelopes[0].Bytes(), []byte("export const b = 2;")) || !bytes.Equal(envelopes[0].Bytes(), envelopes[1].Bytes()) {
    t.Errorf("one worker answers %s, several answer %s", &envelopes[1], &envelopes[0])
  }
}
