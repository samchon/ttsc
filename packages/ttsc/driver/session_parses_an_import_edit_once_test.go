package driver

import (
  "sync/atomic"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// Verifies that an import edit which forces reconstruction costs one
// parse and that the replacement cannot take stale work (#3511).
//
//  1. Add an import of another root and attempt replacement through a lending host.
//  2. Change options, save again, delete the file, restore it and release the loan.
//  3. Apply the edit in a session and check the construction count, parses and type error.
//
// @evidence contracts/testing.md#behavioral-verification ReuseProgram and the lending host expose the interval before the fallback. ApplyAll exercises the full update.
// @evidence contracts/testing.md#independent-expectations Both roots are already loaded. Only the importer has new bytes. A numeric export fails the string assignment.
// @evidence contracts/testing.md#distinguishing-cases The counter proves reuse and release. The returned tree exposes stale options, a missed save or deletion. A separate session test covers mappers.
// @evidence contracts/testing.md#execution-ownership Go discovers this driver unit. The session and both hosts read an in-memory project without a watcher.
func TestSessionParsesAnImportEditOnce(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/value.ts", "export const value = 1;\n")
  main := write("src/main.ts", "export {};\n")
  session := openResidentSession(t, root, LoadProgramOptions{CountParses: true})
  defer session.Close()
  program := session.Program()
  opts := session.sourceFile(main).ParseOptions()
  const edit = "import { value } from './value'; export const text: string = value;\n"
  write("src/main.ts", edit)

  var parses atomic.Int64
  host, release := shimcompiler.LendParsedFiles(program.TSProgram, countSourceLoads(DefaultHost(root, residentDisk(root)), &parses))
  if _, reused := shimcompiler.ReuseProgram(program.TSProgram, opts.PathKey, host); reused {
    t.Fatal("adding an import preserved the old resolutions")
  }
  if file := host.GetSourceFile(opts); file == nil || file.Text() != edit || parses.Load() != 1 {
    t.Errorf("unchanged edit required %d parses, want 1", parses.Load())
  }
  changed := opts
  changed.ExternalModuleIndicatorOptions.Force = !changed.ExternalModuleIndicatorOptions.Force
  if file := host.GetSourceFile(changed); file == nil || file.ParseOptions() != changed {
    t.Fatal("changed module detection received the speculative parse")
  }
  write("src/main.ts", edit+"// second save\n")
  if file := host.GetSourceFile(opts); file == nil || file.Text() != edit+"// second save\n" {
    t.Fatal("second save received the speculative parse")
  }
  memoryDisk(root).remove(main)
  if host.GetSourceFile(opts) != nil {
    t.Fatal("deleted input received the speculative parse")
  }
  write("src/main.ts", edit)
  release()
  before := parses.Load()
  if file := host.GetSourceFile(opts); file == nil || file.Text() != edit || parses.Load() != before+1 {
    t.Fatal("the host kept lending after release")
  }

  initial := program.ParsedFiles()
  updates, loads := session.ApplyAll([]SessionEdit{{Path: main, Content: edit}})
  if delta := program.ParsedFiles() - initial; updates != 0 || loads != 1 || delta != 1 {
    t.Errorf("import edit updates=%d loads=%d parses=%d, want 0 1 1", updates, loads, delta)
  }
  if !containsCode(program.Diagnostics(), 2322) {
    t.Fatal("the replacement missed the invalid assignment")
  }
}
