package ttsc_test

import (
  "bytes"
  "encoding/json"
  "io"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// TestLinkedCheckWarningPreservesSuccess verifies check status and resident
// reuse when an opted-in linked check contributes warnings and errors.
//
//  1. Require successful check, no-emit build and transform with the warning.
//  2. Check the same source in a resident host, then edit it to produce an error.
//  3. Restore the source and require success again with one Program load.
//
// @evidence contracts/testing.md#behavioral-verification The utility check, no-emit build and resident check report diagnostics from actual Program generations. Both transform commands still return TypeScript with a warning-only check.
// @evidence contracts/testing.md#independent-expectations The probe assigns warning severity to one source text and error severity to the edit. The expected statuses come from those severities.
// @evidence contracts/testing.md#distinguishing-cases Warning-only cold and resident checks succeed. A failed edit and warning-only recovery both update the same resident host without loading a second Program.
// @evidence contracts/testing.md#execution-ownership The Go utility test owns the real temporary project, fixed linked registration and in-process request and response pipes. Closing requests ends the host and releases its Program.
func TestLinkedCheckWarningPreservesSuccess(t *testing.T) {
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)
  driver.RegisterPlugin(linkedCheckSeverityProbe{})
  t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", "1")
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"noEmit":true,"types":[]},"files":["main.ts"]}`)
  warning := "export const value = 'notice';\n"
  writeProjectFile(t, root, "main.ts", warning)
  args := []string{"--cwd", root, "--plugins-json", `[{"name":"severity","stage":"check"}]`}
  for _, command := range []struct {
    name string
    run  func([]string, io.Writer, io.Writer) int
    args []string
  }{
    {"check", utility.RunCheckWithIO, args},
    {"build", utility.RunBuildWithIO, append(append([]string{}, args...), "--noEmit")},
  } {
    var stderr bytes.Buffer
    if got := command.run(command.args, io.Discard, &stderr); got != 0 || !strings.Contains(stderr.String(), "linked warning") {
      t.Errorf("%s warning: status=%d stderr=%q", command.name, got, stderr.String())
    }
  }
  source := filepath.Join(root, "main.ts")
  var transformed, transformDiagnostics bytes.Buffer
  transformStatus := utility.RunTransformWithIO(args, &transformed, &transformDiagnostics)
  var transform apiTransformResult
  if err := json.Unmarshal(transformed.Bytes(), &transform); err != nil ||
    transformStatus != 0 || !strings.Contains(transform.TypeScript["main.ts"], "notice") ||
    !strings.Contains(transformDiagnostics.String(), "linked warning") {
    t.Errorf("transform warning: status=%d output=%q diagnostics=%q decode=%v", transformStatus, transformed.String(), transformDiagnostics.String(), err)
  }
  var served bytes.Buffer
  serveStatus := utility.RunServe(strings.NewReader(serveRequestLine(t, source)+"\n"), &served, args)
  var reply serveResponse
  if err := json.Unmarshal(served.Bytes(), &reply); err != nil ||
    serveStatus != 0 || !reply.Found || !strings.Contains(reply.TypeScript, "notice") {
    t.Errorf("serve warning: status=%d output=%q decode=%v", serveStatus, served.String(), err)
  }

  requests, send := io.Pipe()
  receive, responses := io.Pipe()
  done := make(chan int, 1)
  go func() {
    defer requests.Close()
    defer responses.Close()
    done <- utility.RunCheckServe(requests, responses, args)
  }()
  t.Cleanup(func() {
    send.Close()
    receive.Close()
    if status := <-done; status != 0 {
      t.Errorf("check-serve exit status=%d", status)
    }
  })
  encode, decode := json.NewEncoder(send), json.NewDecoder(receive)
  for index, want := range []struct {
    source, message string
    status          int
  }{
    {warning, "linked warning", 0},
    {"export const value = 'fail';\n", "linked error", 2},
    {warning, "linked warning", 0},
  } {
    var changed []string
    if index != 0 {
      writeProjectFile(t, root, "main.ts", want.source)
      changed = []string{source}
    }
    if err := encode.Encode(map[string][]string{"changed": changed}); err != nil {
      t.Fatal(err)
    }
    var result struct {
      Status    int
      Stderr    string
      Telemetry struct {
        ProgramLoads, ProgramUpdates int
        Reused                       bool
      }
    }
    if err := decode.Decode(&result); err != nil {
      t.Fatal(err)
    }
    if result.Status != want.status || !strings.Contains(result.Stderr, want.message) ||
      result.Telemetry.ProgramLoads != 1 || result.Telemetry.ProgramUpdates != index ||
      result.Telemetry.Reused != (index != 0) {
      t.Errorf("resident cycle %d: %+v", index, result)
    }
  }
}

type linkedCheckSeverityProbe struct{}

func (linkedCheckSeverityProbe) CheckDiagnostics(program *driver.Program, _ driver.PluginContext) []driver.Diagnostic {
  for _, source := range program.TSProgram.SourceFiles() {
    if filepath.Base(string(source.FileName())) == "main.ts" {
      if strings.Contains(source.Text(), "'fail'") {
        return []driver.Diagnostic{{Severity: driver.SeverityError, Message: "linked error"}}
      }
      return []driver.Diagnostic{{Severity: driver.SeverityWarning, Message: "linked warning"}}
    }
  }
  return nil
}
