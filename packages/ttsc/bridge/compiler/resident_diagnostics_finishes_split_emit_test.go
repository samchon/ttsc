package compiler_test

import (
  "context"
  "encoding/json"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentDiagnosticsFinishesSplitEmit verifies that a split emit
// publishes one final build record even without pending scripts (#3555).
//
//  1. Compile a declarations-only input and then a project with script work.
//  2. Request separate passes and record every write, including refusals.
//  3. Check the last write, the reported names and the final pending work.
//
// @evidence contracts/testing.md#behavioral-verification EmitWithDeclarationImports uses the upstream incremental writer for both passes.
// @evidence contracts/testing.md#independent-expectations A .d.ts input needs no output. The .ts input needs both .js and .d.ts. Only a successful build may name a reusable record.
// @evidence contracts/testing.md#distinguishing-cases A script update can mask a lost build record. Refusing a declaration invalidates that record while refusing the record itself must report TS5033.
// @evidence contracts/testing.md#execution-ownership This Go unit uses a private disk and a fresh emit on its own Program.
func TestResidentDiagnosticsFinishesSplitEmit(t *testing.T) {
  const declaration = "/project/dist/value.d.ts"
  const script = "/project/dist/value.js"
  const record = "/project/build.tsbuildinfo"
  for _, example := range []struct {
    name    string
    mixed   bool
    refused string
  }{
    {"no scripts", false, ""},
    {"mixed", true, ""},
    {"refused declaration", true, declaration},
    {"refused record", false, record},
  } {
    t.Run(example.name, func(t *testing.T) {
      p := newResidentProject(t, nil)
      p.configure(`"incremental":true,"tsBuildInfoFile":"build.tsbuildinfo"`)
      if example.mixed {
        p.edit("src/value.ts", 0)
      }
      if first := p.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
        t.Fatalf("initial compile: %+v", first)
      }
      p.disk.write(record, "previous")
      p.disk.asked = nil
      if example.refused != "" {
        p.disk.refused = []string{example.refused}
      }
      options := EmitOptions{
        EmitOnly: EmitAll,
        WriteFile: func(name tspath.RootedFilePath, text string, _ *WriteFileData) error {
          return p.disk.WriteFile(name, text)
        },
      }
      parsed := func() func() { return func() {} }
      prepared, restored := false, false
      prepare := func() func() {
        prepared = true
        return func() { restored = true }
      }
      var state ResidentDiagnostics
      result, _, _ := state.EmitWithDeclarationImports(context.Background(), p.program(), p.program(), options, false, parsed, prepare)
      if result == nil || !prepared || !restored {
        t.Fatal("did not finish both passes")
      }
      var writes, names []string
      for _, action := range p.disk.asked {
        if name, ok := strings.CutPrefix(action, "write "); ok {
          writes = append(writes, name)
        }
      }
      for _, name := range result.EmittedFiles {
        names = append(names, name.AsString())
      }
      var want []string
      if example.mixed {
        want = append(want, declaration, script)
      }
      want = append(want, record)
      if !slices.Equal(writes, want) {
        t.Fatalf("split emit lost final write order: got %v, want %v", writes, want)
      }
      if example.refused != "" {
        if len(result.Diagnostics) != 1 || result.Diagnostics[0].Code() != 5033 {
          t.Fatalf("refusal diagnostics: %v", result.Diagnostics)
        }
        want = slices.DeleteFunc(want, func(name string) bool { return name == example.refused || name == record })
      } else if len(result.Diagnostics) != 0 {
        t.Fatalf("unexpected diagnostics: %v", result.Diagnostics)
      }
      if !slices.Equal(names, want) {
        t.Errorf("reported %v, want %v", names, want)
      }
      text := p.disk.files[record].text
      switch example.refused {
      case record:
        if text != "previous" {
          t.Error("overwrote a refused record")
        }
      case declaration:
        if text != "" {
          t.Error("kept a record after a refused output")
        }
      default:
        var info struct {
          Files   []string          `json:"fileNames"`
          Pending []json.RawMessage `json:"affectedFilesPendingEmit"`
        }
        if err := json.Unmarshal([]byte(text), &info); err != nil || len(info.Files) == 0 || len(info.Pending) != 0 {
          t.Errorf("incomplete final record: %s", text)
        }
      }
    })
  }
}
