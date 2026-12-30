package sourceprocess

import (
  "bytes"
  "errors"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestSessionServesOneCommand verifies the control stream and the result file of
// a source-process session.
//
// The SDK sends one line, cancels by closing the stream and trusts the result
// file alone, so a wrong line, an early record or a lost write must not look
// like a finished command.
//
//  1. Run a command that ends only when the stream closes, and require its
//     request, its output streams and its record.
//  2. Refuse a line without its end and malformed requests without running
//     anything, with a record that says so.
//  3. Refuse wrong arguments and a result path that cannot be written.
//
// @evidence contracts/testing.md#behavioral-verification The real session reads the stream and writes the file; the owner of the command is supplied as a value.
// @evidence contracts/testing.md#independent-expectations Requests, records and exit codes are literals of the protocol with the SDK.
// @evidence contracts/testing.md#distinguishing-cases A closed stream is a cancellation after the line and an invalid request before its end.
// @evidence contracts/testing.md#execution-ownership In-package Go unit for every system; it starts no process.
func TestSessionServesOneCommand(t *testing.T) {
  directory := t.TempDir()
  location := filepath.Join(directory, "result.json")
  line := `{"version":1,"command":"tool","args":["a b"],"cwd":` + quoted(directory) + `,"env":{"A":"1"}}` + "\n"

  in, control := io.Pipe()
  go func() { _, _ = io.WriteString(control, line) }()
  var out, stderr bytes.Buffer
  code := serve([]string{"--result", location}, in, &out, &stderr, func(req request, protocolDir string, cancel <-chan struct{}, commandOut, commandErr io.Writer) result {
    if req.Command != "tool" || len(req.Args) != 1 || req.Args[0] != "a b" || req.Env["A"] != "1" || protocolDir != directory {
      t.Errorf("the command is %+v in %q", req, protocolDir)
    }
    select {
    case <-cancel:
      t.Error("an open stream cancelled the command")
    default:
    }
    if _, err := os.Stat(location); !errors.Is(err, os.ErrNotExist) {
      t.Errorf("a record exists before the command ended: %v", err)
    }
    _, _ = io.WriteString(commandOut, "out")
    _, _ = io.WriteString(commandErr, "err")
    _ = control.Close()
    <-cancel
    return failure("ECANCELED", "cancelled")
  })
  record, err := os.ReadFile(location)
  if err != nil {
    t.Fatal(err)
  }
  if code != 0 || out.String() != "out" || stderr.String() != "err" || !strings.Contains(string(record), `"code":"ECANCELED"`) {
    t.Fatalf("exit %d, output %q and %q, record %s", code, out.String(), stderr.String(), record)
  }
  if files, err := os.ReadDir(directory); err != nil || len(files) != 1 {
    t.Fatalf("the session left %v, %v", files, err)
  }

  never := func(request, string, <-chan struct{}, io.Writer, io.Writer) result {
    t.Error("an invalid session ran a command")
    return result{}
  }
  for _, input := range []string{"", strings.TrimSuffix(line, "\n"), "{\n", "{}\n"} {
    if code := serve([]string{"--result", location}, strings.NewReader(input), io.Discard, io.Discard, never); code != 0 {
      t.Fatalf("request %q exits %d", input, code)
    }
    var value result
    if err := readResult(location, &value); err != nil || value.Error == nil || value.Error.Code != "EINVAL" || value.Cleanup != (cleanupProof{}) {
      t.Fatalf("request %q is recorded as %+v, %v", input, value, err)
    }
  }
  for _, args := range [][]string{nil, {"--result"}, {"--output", location}, {"--result", "result.json"}} {
    if code := serve(args, strings.NewReader(line), io.Discard, io.Discard, never); code != 2 {
      t.Errorf("arguments %q exit %d", args, code)
    }
  }
  if code := serve([]string{"--result", filepath.Join(directory, "missing", "result.json")}, strings.NewReader("{\n"), io.Discard, io.Discard, never); code != 1 {
    t.Errorf("an unwritable record exits %d", code)
  }
  // Another system has no job to enter, and Windows needs its name.
  if code := Run([]string{"--inner"}, strings.NewReader(line), io.Discard, io.Discard); code != 2 {
    t.Errorf("a helper without a job exits %d", code)
  }
  if code := Run(nil, strings.NewReader(line), io.Discard, io.Discard); code != 2 {
    t.Errorf("a session without a result path exits %d", code)
  }
  kept := result{Pid: 3}
  if err := readResult(filepath.Join(directory, "missing.json"), &kept); !errors.Is(err, os.ErrNotExist) || kept.Pid != 3 {
    t.Errorf("a missing record was read as %+v, %v", kept, err)
  }
  if err := os.WriteFile(location, []byte(`{"pid":4`), 0600); err != nil {
    t.Fatal(err)
  }
  if err := readResult(location, &kept); err == nil || kept.Pid != 3 {
    t.Errorf("a partial record was read as %+v, %v", kept, err)
  }
}
