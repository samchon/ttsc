package host_test

import (
  "encoding/json"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestProjectEndpointsReturnCompilerEnvelopes verifies that build, check and
// transform report the same finding and each its own payload.
//
//  1. Run the three endpoints on a project with one type error.
//  2. Require code 2, the finding, and the emitted or authored text by key.
//  3. Omit the project directory and require a usage error.
//
// @evidence contracts/testing.md#behavioral-verification Calls the three project endpoints of host.API and asserts exit code, diagnostics, output keys and texts, so a lost finding, an emit from check or a wrong key fails.
// @evidence contracts/testing.md#independent-expectations rootDir and outDir define dist/index.js, 2322 is the compiler code of an unassignable type, and transform must return the authored bytes.
// @evidence contracts/testing.md#distinguishing-cases Emit, no emit and source text are the three payloads; a missing cwd is the usage error of each.
// @evidence contracts/testing.md#execution-ownership Runs the compiler as a library in the native test process on a temporary project, without a JavaScript runtime or a built wasm.
func TestProjectEndpointsReturnCompilerEnvelopes(t *testing.T) {
  api, err := host.NewAPI(host.Config{})
  if err != nil {
    t.Fatal(err)
  }
  const source = "const value: number = 1;\n"
  root := writeProject(t, source)
  for _, endpoint := range []string{"build", "check", "transform"} {
    refuse(t, api, endpoint, nil)
    response := api.Call(endpoint, options(map[string]any{"cwd": root}))
    if response.Code != 2 || response.Stderr != "" {
      t.Fatalf("%s = %#v", endpoint, response)
    }
    var result struct {
      Diagnostics []host.CompileDiagnostic `json:"diagnostics"`
      Output      map[string]string        `json:"output"`
      TypeScript  map[string]string        `json:"typescript"`
    }
    if err := json.Unmarshal([]byte(response.Result), &result); err != nil {
      t.Fatal(err)
    }
    if len(result.Diagnostics) != 1 || result.Diagnostics[0].Code != 2322 {
      t.Fatalf("%s diagnostics = %#v", endpoint, result.Diagnostics)
    }
    _, emitted := result.Output["dist/index.js"]
    if emitted != (endpoint == "build") || (endpoint != "build" && len(result.Output) != 0) {
      t.Fatalf("%s output = %q", endpoint, result.Output)
    }
    if endpoint == "transform" && result.TypeScript["src/index.ts"] != source {
      t.Fatalf("transformed text = %q", result.TypeScript)
    }
  }
}
