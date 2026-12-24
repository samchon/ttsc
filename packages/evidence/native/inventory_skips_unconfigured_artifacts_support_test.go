package evidence

import (
  "encoding/json"
  "io"
  "os/exec"
  "testing"
)

// decodeInventoryConfig decodes a graph and anchors it, the way Check does.
//
// The anchoring is not incidental. A loader walks a population's resolved base,
// and decoding alone leaves that base empty — so a case that skipped this step
// would exercise a configuration no consumer can produce.
func decodeInventoryConfig(t *testing.T, root string, raw string) graphConfig {
  t.Helper()
  config, problems := decodeGraphConfig(json.RawMessage(raw))
  if len(problems) != 0 {
    t.Fatalf("configuration must decode cleanly, got: %v", problems)
  }
  config.bridge = noProcess
  resolveGraphBases(root, &config)
  return config
}

// noProcess is the bridge of a case that supplies no answer: whatever asks a
// loader hears that its program does not exist.
var noProcess = evidenceBridgeEdge{
  lookPath: func(name string) (string, error) { return name, nil },
  run:      func(*exec.Cmd) error { return exec.ErrNotFound },
}

// answering is the bridge whose process writes one answer and ends well.
func answering(answer string) evidenceBridgeEdge {
  return evidenceBridgeEdge{
    lookPath: noProcess.lookPath,
    run: func(command *exec.Cmd) error {
      _, err := io.WriteString(command.Stdout, answer)
      return err
    },
  }
}
