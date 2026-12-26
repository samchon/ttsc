package compiler_test

import (
  "context"
  "encoding/json"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationDeclinesCorruptSnapshots verifies that an invalid
// file number or null diagnostic cannot interrupt the next compile (#3227).
//
//  1. Write valid build information and keep an independent checked state.
//  2. Insert a bad file index or a null entry without breaking JSON syntax.
//  3. Require a private read to preserve the state and its options. Let a
//     resident disk reader repair the document and retry the original bytes.
//
// @evidence contracts/testing.md#behavioral-verification Both the byte reader and the disk reader import a modified upstream document.
// @evidence contracts/testing.md#independent-expectations The project has fewer than 1000 files and no diagnostic can have a null owner record.
// @evidence contracts/testing.md#distinguishing-cases Syntax-only validation accepts both documents. A failed private read must keep the old result and a failed disk read must check all sources.
// @evidence contracts/testing.md#execution-ownership The disk, compiler, bytes and retry all belong to this in-process Go unit.
func TestResidentCompilationDeclinesCorruptSnapshots(t *testing.T) {
  for _, field := range []string{"changeFileSet", "emitDiagnosticsPerFile"} {
    t.Run(field, func(t *testing.T) {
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
      document[field] = json.RawMessage("[1000]")
      if field == "emitDiagnosticsPerFile" {
        document[field] = json.RawMessage("[null]")
      }
      bad, err := json.Marshal(document)
      if err != nil {
        t.Fatal(err)
      }
      program := project.program()
      var state ResidentDiagnostics
      state.Diagnostics(ctx, program)
      opts := program.CommandLine().CompilerOptions()
      incremental, anchor := opts.Incremental, opts.TsBuildInfoFile
      if state.LoadBuildInfo(program.CommandLine(), program.Host(), "/project/private.tsbuildinfo", bad) ||
        !state.Settled() || opts.Incremental != incremental || opts.TsBuildInfoFile != anchor {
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
