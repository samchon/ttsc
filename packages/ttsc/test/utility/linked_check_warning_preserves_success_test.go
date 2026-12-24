package ttsc_test

import (
  "bytes"
  "encoding/json"
  "io"
  "os"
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
//  3. Restore the source, then edit and restore an external rule input.
//  4. Require one Program load and no source update for the external edits.
//
// @evidence contracts/testing.md#behavioral-verification The utility check, no-emit build and resident check report diagnostics from actual Program generations. Both transform commands still return TypeScript with a warning-only check.
// @evidence contracts/testing.md#independent-expectations The probe assigns warning severity to the initial inputs and error severity to edits in either the source or the rule's input file.
// @evidence contracts/testing.md#distinguishing-cases Warning-only cold and resident checks succeed. Source and external failures both recover without a second Program load. Only source edits update the Program.
// @evidence contracts/testing.md#execution-ownership The Go utility test owns the real temporary project, fixed linked registration and in-process request and response pipes. Closing requests ends the host and releases its Program.
func TestLinkedCheckWarningPreservesSuccess(t *testing.T) {
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)
  driver.RegisterPlugin(linkedCheckSeverityProbe{})
  t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", "1")
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"noEmit":true,"types":[]},"files":["main.ts"]}`)
  warning := "export const value = 'notice';\n"
  writeProjectFile(t, root, "main.ts", warning)
  writeProjectFile(t, root, "rule.txt", "notice")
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
  rule := filepath.Join(root, "rule.txt")
  for index, want := range []struct {
    source, external, message string
    status, updates           int
  }{
    {message: "linked warning"},
    {source: "export const value = 'fail';\n", message: "linked error", status: 2, updates: 1},
    {source: warning, message: "linked warning", updates: 2},
    {external: "fail", message: "linked error", status: 2, updates: 2},
    {external: "notice", message: "linked warning", updates: 2},
  } {
    request := map[string][]string{}
    if want.source != "" {
      writeProjectFile(t, root, "main.ts", want.source)
      request["changed"] = []string{source}
    }
    if want.external != "" {
      writeProjectFile(t, root, "rule.txt", want.external)
      request["changed"], request["external"] = []string{rule}, []string{rule}
    }
    if err := encode.Encode(request); err != nil {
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
      result.Telemetry.ProgramLoads != 1 || result.Telemetry.ProgramUpdates != want.updates ||
      result.Telemetry.Reused != (index != 0) {
      t.Errorf("resident cycle %d: %+v", index, result)
    }
  }
}

type linkedCheckSeverityProbe struct{}

func (linkedCheckSeverityProbe) CheckDiagnostics(program *driver.Program, context driver.PluginContext) []driver.Diagnostic {
  external, err := os.ReadFile(filepath.Join(context.Cwd, "rule.txt"))
  if err != nil {
    return []driver.Diagnostic{{Severity: driver.SeverityError, Message: err.Error()}}
  }
  for _, source := range program.TSProgram.SourceFiles() {
    if filepath.Base(string(source.FileName())) == "main.ts" {
      if strings.Contains(source.Text(), "'fail'") || string(external) == "fail" {
        return []driver.Diagnostic{{Severity: driver.SeverityError, Message: "linked error"}}
      }
      return []driver.Diagnostic{{Severity: driver.SeverityWarning, Message: "linked warning"}}
    }
  }
  return nil
}
