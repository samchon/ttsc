package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

// TestConfigLoaderCommandRecordsWhatItObserved verifies that a traced evaluation
// records its process and the bytes it answered with, and that the record of
// each failure names the failure.
//
// The end-to-end cases prove from this record which child ran and what it said.
// An event that claims a result nobody read would let them pass on nothing.
//
//  1. Run the command of a loader that succeeds, fails with a reason, fails
//     before it writes, and succeeds without a result.
//  2. Read the three events of each run back from the trace.
//  3. Open the trace of a source below a directory, a file, a relative path and
//     nothing, and append to a trace whose directory is gone.
//
// @evidence contracts/testing.md#behavioral-verification runConfigLoaderCommand runs with a trace the test owns, and the decoded events and captured payloads are compared with the authored outcome of each run.
// @evidence contracts/testing.md#independent-expectations The process number, the arguments, the exit and the result bytes are authored by the supplied process, so each event has one right content.
// @evidence contracts/testing.md#distinguishing-cases A result that was read, one that was not there and one that was never looked for differ in the outcome of the read. Only the accepted result is normalized. A disabled trace and an unusable directory both record nothing.
// @evidence contracts/testing.md#execution-ownership The process is a supplied function and none starts. The trace lies in a directory of the test, and the trace of this process stays untouched.
func TestConfigLoaderCommandRecordsWhatItObserved(t *testing.T) {
  root := realProjectPath(t.TempDir())
  config := filepath.Join(root, "lint.config.js")
  writeFile(t, config, "module.exports = {};\n")
  accepted := fmt.Sprintf(`{"dependencies":[{"digest":%q,"identityStable":true,"kind":"file","path":%s,"realpath":%s,"scope":"watch"}],"environment":{"reads":[]},"value":{}}`,
    strings.Repeat("0", 64), jsonText(t, config), jsonText(t, config))
  stopped := errors.New("exit status 7")
  for index, run := range []struct {
    name    string
    result  string
    started bool
    status  error
    // read is the outcome of the only read of the result file.
    read    string
    capture string
    failure string
  }{
    {"an accepted result", accepted, true, nil, "complete", "complete", ""},
    {"a failure with a reason", `{"__ttscLoaderError":"no config"}`, true, stopped, "complete", "complete", "@ttsc/lint: load config file " + config + ": no config"},
    {"a failure to start", "", false, stopped, "IO-failed", "absent", "@ttsc/lint: load config file " + config + ": exit status 7"},
    {"a success without a result", "", true, nil, "IO-failed", "absent", "@ttsc/lint: read config file " + config + " result: "},
  } {
    trace := filepath.Join(root, fmt.Sprint("trace", index))
    if err := os.Mkdir(trace, 0o755); err != nil {
      t.Fatal(err)
    }
    source := newLintTraceSource()
    observation := source.invocation(trace)
    output := filepath.Join(root, fmt.Sprint("result", index))
    evaluated, err := runConfigLoaderCommand(observation, exec.Command("authored-loader", "argument"), func(cmd *exec.Cmd) error {
      if run.result != "" {
        writeFile(t, output, run.result)
      }
      if run.started {
        cmd.Process, cmd.ProcessState = &os.Process{Pid: 4242}, &os.ProcessState{}
      }
      return run.status
    }, config, "config file", output)
    if evaluated.traceInvocation != observation || observation.inner.ID() == "" {
      t.Errorf("%s: the evaluation does not carry its trace", run.name)
    }
    if (err == nil) != (run.failure == "") || (err != nil && !strings.HasPrefix(err.Error(), run.failure)) {
      t.Errorf("%s: %v", run.name, err)
    }

    events := traceEvents(t, trace)
    if len(events) != 3 || events[0].Event != "process-attempt" || events[1].Event != "process-result" || events[2].Event != "config-loader-result" {
      t.Errorf("%s: recorded %+v", run.name, events)
      continue
    }
    attempt, process, result := events[0].Data, events[1].Data, events[2].Data
    if fmt.Sprint(attempt["argv"]) != "[authored-loader argument]" || attempt["cwdInherited"] != true {
      t.Errorf("%s: the attempt is %v", run.name, attempt)
    }
    pid := float64(0)
    if run.started {
      pid = 4242
    }
    _, exited := process["exitCode"]
    if process["pid"] != pid || process["started"] != run.started || exited != run.started || process["success"] != (run.status == nil) || (process["error"] == nil) != (run.status == nil) {
      t.Errorf("%s: the process is %v", run.name, process)
    }
    raw, _ := result["raw"].(map[string]any)
    failure, _ := result["error"].(string)
    if result["readOutcome"] != run.read || raw["outcome"] != run.capture || result["success"] != (err == nil) || result["dependenciesTracked"] != (err == nil) ||
      result["normalizationAccepted"] != (err == nil) || !strings.HasPrefix(failure, run.failure) {
      t.Errorf("%s: the result is %v", run.name, result)
    }
    if payload, ok := raw["path"].(string); ok {
      assertFileText(t, filepath.Join(trace, payload), run.result)
    }
  }

  file := filepath.Join(root, "file")
  writeFile(t, file, "")
  for _, unusable := range []string{"", "relative", file, filepath.Join(root, "absent")} {
    source := newLintTraceSource()
    if first, second := source.invocation(unusable), source.invocation(unusable); first != nil || second != nil {
      t.Errorf("a trace below %q records", unusable)
    }
  }
  source := newLintTraceSource()
  first, second := source.invocation(root), source.invocation(root)
  if first == nil || second == nil || first.inner.ID() == second.inner.ID() {
    t.Errorf("one source gives the invocations %+v and %+v", first, second)
  }
  if mismatched := source.invocation(filepath.Join(root, "other")); mismatched != nil {
    t.Errorf("a mismatched root must not reuse the locked sink: %+v", mismatched)
  }

  // A data value no JSON has, and then a directory that is gone, each leave the
  // trace incomplete. Neither reaches the caller.
  events := filepath.Join(root, "events")
  if err := os.Mkdir(events, 0o755); err != nil {
    t.Fatal(err)
  }
  lossy := newLintTraceSource().invocation(events)
  lossy.record("unencodable", map[string]any{"value": func() {}})
  if recorded := traceEvents(t, events); len(recorded) != 1 || recorded[0].Event != "trace-integrity-failure" || recorded[0].Data["failedEvent"] != "unencodable" {
    t.Errorf("an event no JSON has left %+v", recorded)
  }
  if err := os.RemoveAll(events); err != nil {
    t.Fatal(err)
  }
  lossy.record("unwritable", nil)
  if _, err := os.Lstat(events); !errors.Is(err, os.ErrNotExist) {
    t.Errorf("an event made the directory of a trace: %v", err)
  }
}

type traceEvent struct {
  Event string         `json:"event"`
  Data  map[string]any `json:"data"`
}

// traceEvents decodes the one event file of a trace.
func traceEvents(t *testing.T, root string) []traceEvent {
  t.Helper()
  files, err := filepath.Glob(filepath.Join(root, "*.jsonl"))
  if err != nil || len(files) != 1 {
    t.Fatalf("the trace has the event files %v (%v)", files, err)
  }
  body, err := os.ReadFile(files[0])
  if err != nil {
    t.Fatal(err)
  }
  var events []traceEvent
  for _, line := range strings.Split(strings.TrimSpace(string(body)), "\n") {
    var event traceEvent
    if err := json.Unmarshal([]byte(line), &event); err != nil {
      t.Fatal(err)
    }
    events = append(events, event)
  }
  return events
}

func jsonText(t *testing.T, value string) string {
  t.Helper()
  body, err := json.Marshal(value)
  if err != nil {
    t.Fatal(err)
  }
  return string(body)
}
