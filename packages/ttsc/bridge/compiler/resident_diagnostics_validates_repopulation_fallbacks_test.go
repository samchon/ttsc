package compiler_test

import (
  "encoding/json"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentDiagnosticsValidatesRepopulationFallbacks verifies that raw
// text cannot conceal an unreadable diagnostic fallback (#3555).
//
//  1. Save a valid incremental build and supply a raw external message.
//  2. Request repopulation with a bad key or insufficient arguments.
//  3. Check the message itself, a chain entry and related information.
//
// @evidence contracts/testing.md#behavioral-verification LoadBuildInfo imports the edited compiler document before diagnostics are displayed.
// @evidence contracts/testing.md#independent-expectations An external message supplies its own text. An unknown key has no translation and TS5033 requires two arguments.
// @evidence contracts/testing.md#distinguishing-cases The raw message remains valid without repopulation. Both an unknown kind and a mode mismatch without a file require the fallback.
// @evidence contracts/testing.md#execution-ownership This Go unit owns its Program, disk and document bytes.
func TestResidentDiagnosticsValidatesRepopulationFallbacks(t *testing.T) {
  p := openResidentProject(t, nil, `"strict":true,"incremental":true`)
  if first := p.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
    t.Fatalf("initial compile: %+v", first)
  }
  name := p.buildInformation()
  var document map[string]json.RawMessage
  if err := json.Unmarshal([]byte(p.disk.files[name].text), &document); err != nil {
    t.Fatal(err)
  }
  program := p.program()
  const raw = `{"source":"plugin","messageText":"cached","messageKey":"unknown"}`
  const bad = `{"messageText":"cached","messageKey":"unknown","repopulateInfo":{"kind":99}}`
  for _, example := range []struct {
    name, report string
    valid        bool
  }{
    {"raw", raw, true},
    {"top", bad, false},
    {"chain", `{"messageText":"outer","messageChain":[` + bad + `]}`, false},
    {"related", `{"messageText":"outer","relatedInformation":[` + bad + `]}`, false},
    {"arguments", `{"noFile":true,"messageText":"cached","messageKey":"Could_not_write_file_0_Colon_1_5033","messageArgs":["out.js"],"repopulateInfo":{"kind":1}}`, false},
  } {
    document["semanticDiagnosticsPerFile"] = json.RawMessage(`[[1,[` + example.report + `]]]`)
    data, err := json.Marshal(document)
    if err != nil {
      t.Fatal(err)
    }
    var state ResidentDiagnostics
    if ok := state.LoadBuildInfo(program.CommandLine(), program.Host(), name, data); ok != example.valid {
      t.Errorf("diagnostic fallback %s accepted=%t, want %t", example.name, ok, example.valid)
    }
  }
}
