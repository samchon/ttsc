package evidence

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
)

// tracedEvent is one line of a trace.
type tracedEvent struct {
  Event      string         `json:"event"`
  Sequence   int            `json:"sequence"`
  Invocation string         `json:"invocation"`
  Instance   string         `json:"instance"`
  PID        int            `json:"pid"`
  Data       map[string]any `json:"data"`
}

// readTrace returns the events of the one stream in a folder.
func readTrace(t *testing.T, directory string) []tracedEvent {
  t.Helper()
  streams, err := filepath.Glob(filepath.Join(directory, "*.jsonl"))
  if err != nil || len(streams) != 1 {
    t.Fatalf("streams %q, err=%v", streams, err)
  }
  body, err := os.ReadFile(streams[0])
  if err != nil {
    t.Fatal(err)
  }
  events := []tracedEvent{}
  for _, line := range bytes.Split(bytes.TrimSpace(body), []byte("\n")) {
    var event tracedEvent
    if len(line) == 0 {
      continue
    }
    if err := json.Unmarshal(line, &event); err != nil {
      t.Fatalf("%q: %v", line, err)
    }
    events = append(events, event)
  }
  return events
}

// tracedNames returns each event as its lookup's ordinal and its name.
func tracedNames(events []tracedEvent) []string {
  names := []string{}
  for _, event := range events {
    names = append(names, event.Invocation[len(event.Instance)+1:]+" "+event.Event)
  }
  return names
}
