package compiler_test

import (
  "bytes"
  "context"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentDiagnosticsHoldOnlyAStateTheyCanRead verifies what a state takes
// from a record, and that it answers for nothing but the generation it holds.
//
// The record of an emit carries its proofs in a field, and the private one in a
// second line. Paths of a record are relative to its anchor, so a relative
// anchor would let the working directory decide which files it means.
//
//  1. Write the record of a clean project, and refuse a relative anchor.
//  2. Read it back plain, with proofs in the field, with a broken field and
//     under a relative anchor. A record that is read leaves no file to check.
//  3. Ask the references of a file of the project and of another one.
//  4. Cancel an emit before it starts, and require no answer and no write.
//
// @evidence contracts/testing.md#behavioral-verification ResidentDiagnostics reads, writes and emits over a Program that upstream loads.
// @evidence contracts/testing.md#independent-expectations The documented anchor rule and an unchanged project fix which records are read and that no file is checked.
// @evidence contracts/testing.md#distinguishing-cases Every refused record differs from an accepted one in its anchor or its proofs alone.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestResidentDiagnosticsHoldOnlyAStateTheyCanRead(t *testing.T) {
  const anchor = "/project/state.tsbuildinfo"
  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  p.compile("first", ResidentChange{})
  program := p.program()
  var state ResidentDiagnostics
  if found := state.Diagnostics(t.Context(), program); len(found) != 0 {
    t.Fatalf("unexpected diagnostics: %v", found)
  }
  if data, err := state.WriteBuildInfo(t.Context(), "state.tsbuildinfo"); err == nil || data != nil {
    t.Errorf("a relative anchor wrote %q, error %v", data, err)
  }
  saved, err := state.WriteBuildInfo(t.Context(), anchor)
  if err != nil || !bytes.HasSuffix(saved, []byte("}")) {
    t.Fatalf("wrote %q, error %v", saved, err)
  }
  with := func(field string) []byte {
    return append(bytes.Clone(saved[:len(saved)-1]), `,"ttscFileProofs":"`+field+`"}`...)
  }
  for _, row := range []struct {
    name, anchor string
    data         []byte
    read         bool
  }{
    {"plain", anchor, saved, true},
    {"proofs", anchor, with("AAAAAAAAAAE="), true},
    {"cut proofs", anchor, with("AAAA"), false},
    {"relative", "state.tsbuildinfo", saved, false},
    {"empty line", anchor, []byte("\n"), false},
  } {
    var restored ResidentDiagnostics
    if read := restored.LoadBuildInfo(program.CommandLine(), program.Host(), row.anchor, row.data); read != row.read {
      t.Errorf("%s: read=%v, want %v", row.name, read, row.read)
    }
    checked := len(program.GetSourceFiles())
    if row.read {
      checked = 0
    }
    if found := restored.Diagnostics(t.Context(), program); len(found) != 0 || restored.Checked() != checked {
      t.Errorf("%s: checked %d files, want %d: %v", row.name, restored.Checked(), checked, found)
    }
  }

  reader := program.GetSourceFile("/project/src/reader.ts")
  if paths, known := state.ReferencedFilePaths(program, reader); !known || len(paths) != 1 || paths[0] != "/project/src/value.ts" {
    t.Errorf("reader: %v, known=%v", paths, known)
  }
  other := newResidentProject(t, []string{"--noEmit"})
  other.configure(`"strict":true`)
  other.disk.write("/project/src/foreign.ts", "import './library';\n")
  other.compile("other", ResidentChange{})
  if paths, known := state.ReferencedFilePaths(program, other.program().GetSourceFile("/project/src/foreign.ts")); known || paths != nil {
    t.Errorf("a foreign file: %v, known=%v", paths, known)
  }

  cancelled, cancel := context.WithCancel(t.Context())
  cancel()
  var emits ResidentDiagnostics
  result, found, checked := emits.EmitWithBuildInfo(cancelled, program, EmitOptions{
    WriteFile: func(name tspath.RootedFilePath, _ string, _ *WriteFileData) error {
      t.Errorf("a cancelled emit wrote %s", name)
      return nil
    },
  }, true, nil)
  if result != nil || len(found) != 0 || checked != 0 {
    t.Errorf("a cancelled emit answered %v, %v after %d files", result, found, checked)
  }
}
