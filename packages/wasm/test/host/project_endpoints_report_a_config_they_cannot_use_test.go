package host_test

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestProjectEndpointsReportAConfigTheyCannotUse verifies that a config the
// compiler refuses is a finding, and one that does not exist is a failure.
//
//  1. Ask each project endpoint for a project whose config has a wrong option.
//     Require code 2, that finding and an empty payload.
//  2. Ask the same endpoints for a config that does not exist, and require an
//     explanation without a payload.
//  3. Open a snapshot over the wrong config, and require the finding's text.
//
// @evidence contracts/testing.md#behavioral-verification Calls the endpoints of host.API and compares the code, the finding and the payload, so an ignored config error, an emit from it or an empty explanation fails.
// @evidence contracts/testing.md#independent-expectations 6046 is the compiler code of an option value outside its list; the envelope documents a payload only for a request that was answered.
// @evidence contracts/testing.md#distinguishing-cases A refused config has findings and no Program, an absent one has neither; a snapshot can answer nothing for both.
// @evidence contracts/testing.md#execution-ownership Runs the compiler as a library in the native test process on a temporary project.
func TestProjectEndpointsReportAConfigTheyCannotUse(t *testing.T) {
  api, err := host.NewAPI(host.Config{})
  if err != nil {
    t.Fatal(err)
  }
  root := writeProject(t, "export const value = 1;\n")
  if err := os.WriteFile(filepath.Join(root, "wrong.json"), []byte(`{"compilerOptions":{"target":"none"},"files":["src/index.ts"]}`), 0o644); err != nil {
    t.Fatal(err)
  }
  for endpoint, empty := range map[string]string{"build": "output", "check": "output", "transform": "typescript"} {
    refuse(t, api, endpoint, map[string]any{"cwd": root, "tsconfig": "missing.json"})
    response := api.Call(endpoint, options(map[string]any{"cwd": root, "tsconfig": "wrong.json"}))
    var diagnostics struct {
      Diagnostics []host.CompileDiagnostic `json:"diagnostics"`
    }
    var payload map[string]json.RawMessage
    for _, out := range []any{&diagnostics, &payload} {
      if err := json.Unmarshal([]byte(response.Result), out); err != nil {
        t.Fatalf("%s = %#v: %v", endpoint, response, err)
      }
    }
    found := diagnostics.Diagnostics
    if response.Code != 2 || len(found) != 1 || found[0].Code != 6046 || string(payload[empty]) != "{}" {
      t.Errorf("%s = %#v, want finding 6046 and an empty %s", endpoint, response, empty)
    }
  }
  opened := api.Call("snapshot", options(map[string]any{"cwd": root, "tsconfig": "wrong.json"}))
  if opened.Code != 2 || opened.Result != "" || !strings.Contains(opened.Stderr, "target") {
    t.Errorf("snapshot = %#v, want the text of the finding", opened)
  }
}
