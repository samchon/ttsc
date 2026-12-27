package compiler_test

import (
  "context"
  "encoding/json"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationDeclinesCorruptSnapshots verifies that an invalid
// file number or unreadable diagnostic cannot interrupt the next compile (#3227).
//
//  1. Write valid build information and keep an independent checked state.
//  2. Damage a file index, record, range or nested message without breaking JSON syntax.
//  3. Require a private read to preserve the state and its options. Let a
//     resident disk reader repair the document and retry the original bytes.
//
// @evidence contracts/testing.md#behavioral-verification Both the byte reader and the disk reader import a modified upstream document.
// @evidence contracts/testing.md#independent-expectations The project has fewer than 1000 files. No diagnostic has a null owner, an unknown key or category 99. TS5033 needs both arguments. A defined core.TextRange has ordered, nonnegative int32 positions.
// @evidence contracts/testing.md#distinguishing-cases File indices are read immediately but diagnostic keys may be resolved only on display. Invalid ranges include a partial sentinel, reversed ends and a nested offset that would wrap to zero. A failed private read keeps the old result and a failed disk read checks all sources.
// @evidence contracts/testing.md#execution-ownership The disk, compiler, bytes and retry all belong to this in-process Go unit.
func TestResidentCompilationDeclinesCorruptSnapshots(t *testing.T) {
  for _, damage := range []struct{ name, field, value string }{
    {"changeFileSet", "changeFileSet", "[1000]"},
    {"emitDiagnosticsPerFile", "emitDiagnosticsPerFile", "[null]"},
    {"key", "semanticDiagnosticsPerFile", `[[1,[{"noFile":true,"messageKey":"unknown"}]]]`},
    {"arguments", "emitDiagnosticsPerFile", `[[1,[{"messageKey":"Could_not_write_file_0_Colon_1_5033","messageArgs":["out.js"]}]]]`},
    {"chain", "semanticDiagnosticsPerFile", `[[1,[{"messageText":"outer","messageChain":[{"messageKey":"unknown"}]}]]]`},
    {"related", "emitDiagnosticsPerFile", `[[1,[{"messageText":"outer","relatedInformation":[{"messageKey":"unknown"}]}]]]`},
    {"category", "semanticDiagnosticsPerFile", `[[1,[{"messageText":"outer","category":99}]]]`},
    {"negative", "semanticDiagnosticsPerFile", `[[1,[{"messageText":"bad","pos":-1,"end":1}]]]`},
    {"reversed", "semanticDiagnosticsPerFile", `[[1,[{"messageText":"bad","pos":2,"end":1}]]]`},
    {"overflow", "emitDiagnosticsPerFile", `[[1,[{"messageText":"outer","relatedInformation":[{"messageText":"bad","pos":4294967296,"end":4294967296}]}]]]`},
  } {
    t.Run(damage.name, func(t *testing.T) {
      defer func() {
        if fault := recover(); fault != nil {
          t.Fatalf("corrupt snapshot panicked: %v", fault)
        }
      }()
      ctx := context.Background()
      project := openResidentProject(t, nil, `"strict":true,"incremental":true`)
      if first := project.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
        t.Fatalf("initial result: %+v", first)
      }
      name := project.buildInformation()
      valid := []byte(project.disk.files[name].text)
      var document map[string]json.RawMessage
      if err := json.Unmarshal(valid, &document); err != nil {
        t.Fatal(err)
      }
      document[damage.field] = json.RawMessage(damage.value)
      bad, err := json.Marshal(document)
      if err != nil {
        t.Fatal(err)
      }
      program := project.program()
      var state ResidentDiagnostics
      state.Diagnostics(ctx, program)
      opts := program.CommandLine().CompilerOptions()
      incremental, anchor := opts.Incremental, opts.TsBuildInfoFile
      if state.LoadBuildInfo(program.CommandLine(), program.Host(), "/project/private.tsbuildinfo", bad) {
        t.Fatalf("accepted an invalid diagnostic or file record in %s", damage.field)
      }
      if !state.Settled() || opts.Incremental != incremental || opts.TsBuildInfoFile != anchor {
        t.Fatal("a declined import changed the checked state or its options")
      }
      project.disk.write(name, string(bad))
      repaired := project.host.Compile(ResidentChange{Complete: true, Paths: []string{name}})
      if repaired.Declined || repaired.Status != 0 || repaired.Checked != len(program.GetSourceFiles()) || project.disk.files[name].text == string(bad) {
        t.Errorf("failed to recover from the disk document: %+v", repaired)
      }
      if !state.LoadBuildInfo(program.CommandLine(), program.Host(), name, valid) {
        t.Fatal("declined valid retry")
      }
      if reports := state.Diagnostics(ctx, program); len(reports) != 0 || state.Checked() != 0 {
        t.Errorf("valid retry: %v, checked %v", reports, state.CheckedPaths())
      }
    })
  }
}
