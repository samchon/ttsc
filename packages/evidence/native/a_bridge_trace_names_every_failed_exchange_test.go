package evidence

import (
  "errors"
  "io"
  "os"
  "os/exec"
  "slices"
  "testing"
  "time"
)

/**
 * Verifies a trace tells how far an exchange came before it failed.
 *
 * The end-to-end tests count the processes that started. A failure recorded as
 * an attempt, or an attempt recorded as a preparation failure, makes that count
 * wrong.
 *
 * 1. Ask with a request that JSON cannot hold and with no Node.js to find.
 * 2. Ask a process that ends with an error and one that writes other text.
 * 3. Compare the events and the reason of the last one.
 *
 * @evidence contracts/testing.md#behavioral-verification evidenceBridge.ask runs with an open trace, and the case reads the events that reached the disk.
 * @evidence contracts/testing.md#independent-expectations Each row states the events, the outcome and the reason as literals.
 * @evidence contracts/testing.md#distinguishing-cases The first two rows end before a process and record no attempt. The third ends without a process identifier and saves no output, while the fourth saves the text that it could not read.
 * @evidence contracts/testing.md#execution-ownership TestABridgeTraceNamesEveryFailedExchange is a Go unit entry whose process is a function. It writes in its own temporary folders.
 */
func TestABridgeTraceNamesEveryFailedExchange(t *testing.T) {
  t.Setenv("TTSC_NODE_BINARY", "")
  bridge := evidenceBridge{kind: "small", label: "Small loader", loader: "small", timeout: time.Minute, outputLimit: 64, errorLimit: 64}
  for _, row := range []struct {
    name    string
    request any
    edge    evidenceBridgeEdge
    events  []string
    field   string
    reason  string
    outcome string
    capture string
  }{
    {
      name: "request", request: func() {}, edge: noProcess,
      events: []string{"1 bridge-result"},
      field:  "preparationError", reason: "json: unsupported type: func()", outcome: "not-attempted", capture: "absent",
    },
    {
      name: "program", edge: evidenceBridgeEdge{
        lookPath: func(string) (string, error) { return "", exec.ErrNotFound },
        run:      noProcess.run,
      },
      events: []string{"1 bridge-request", "1 bridge-result"},
      field:  "preparationError", reason: "Node.js executable was not found", outcome: "not-attempted", capture: "absent",
    },
    {
      name: "process", edge: ending("", "", errors.New("exit status 1")),
      events: []string{"1 bridge-request", "1 process-attempt", "1 process-result", "1 bridge-result"},
      field:  "unmarshalError", reason: "", outcome: "not-attempted", capture: "absent",
    },
    {
      name: "output", edge: evidenceBridgeEdge{
        lookPath: noProcess.lookPath,
        run: func(command *exec.Cmd) error {
          command.Process = &os.Process{Pid: 7}
          _, err := io.WriteString(command.Stdout, "log")
          return err
        },
      },
      events: []string{"1 bridge-request", "1 process-attempt", "1 process-result", "1 bridge-result"},
      field:  "unmarshalError", reason: "invalid character 'l' looking for beginning of value", outcome: "failed", capture: "complete",
    },
  } {
    t.Run(row.name, func(t *testing.T) {
      directory := t.TempDir()
      t.Setenv("TTSC_E2E_TRACE", directory)
      trace := (&evidenceTraceSink{}).open(bridge.kind)
      result := map[string]any{}
      if err := bridge.ask(row.edge, directory, row.request, &result, trace, map[string]any{}, nil); err == nil {
        t.Fatal("the exchange succeeded")
      }
      events := readTrace(t, directory)
      if names := tracedNames(events); !slices.Equal(names, row.events) {
        t.Fatalf("events %q, want %q", names, row.events)
      }
      last := events[len(events)-1].Data
      stdout, _ := last["stdout"].(map[string]any)
      if last[row.field] != row.reason || last["unmarshalOutcome"] != row.outcome || stdout["capture"] != row.capture {
        t.Errorf("result %v, want %s %q, %s, %s", last, row.field, row.reason, row.outcome, row.capture)
      }
      if row.name == "process" && (events[2].Data["error"] != "exit status 1" || events[2].Data["started"] != false) {
        t.Errorf("process %v", events[2].Data)
      }
    })
  }
}
