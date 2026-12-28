package driver

import (
  "path/filepath"
  "reflect"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestSourceInputReplayRequiresAgreement verifies that overlapping compiler
// questions keep their answers and conflicts across both observers (#3506).
//
//  1. Look up a link in one observer and read its target in the other.
//  2. Require both answers and a failed read on repeated queries.
//  3. Create the missing file and require a reload.
//  4. Record conflicting text between observers or inside the source observer.
//
// @evidence contracts/testing.md#behavioral-verification Program.CompilerObservations and both replay methods consume compiler predicates recorded on a memory disk.
// @evidence contracts/testing.md#independent-expectations The disk declares which link leads to the read file. Two distinct texts cannot describe one load, even after the first returns.
// @evidence contracts/testing.md#distinguishing-cases A failed read is repeatable. A conflict within one observer or between observers precludes reuse.
// @evidence contracts/testing.md#execution-ownership Go discovers this in-package unit. The memory disk models links without native privileges or a host process.
func TestSourceInputReplayRequiresAgreement(t *testing.T) {
  root := tspath.NormalizePath(t.TempDir())
  file := func(name string) tspath.RootedFilePath { return tspath.RootedFilePath(root + "/" + name) }
  link, target, missing := file("link.ts"), file("a.ts"), file("missing.ts")
  for _, sameObserver := range []bool{false, true} {
    disk := newLinkedDisk(root)
    program := &Program{inputObserver: inputledger.New(disk), sourceInputs: inputledger.New(disk)}
    program.inputObserver.FileExists(link)
    program.inputObserver.FileExists(target)
    program.sourceInputs.ReadFile(target)
    program.sourceInputs.ReadFile(missing)
    first, complete := program.CompilerObservations()
    alias := first[filepath.Clean(string(link))]
    absent := first[filepath.Clean(string(missing))].ReadFile
    if !complete || len(first) != 3 || alias.FileExists == nil || !*alias.FileExists || alias.ReadFile == nil || !alias.ReadFile.OK || absent == nil || absent.OK {
      t.Errorf("split source predicates were lost, complete=%t link=%+v missing=%+v", complete, alias, absent)
    }
    if again, ok := program.CompilerObservations(); !ok || !reflect.DeepEqual(again, first) || !program.InputsAreCurrentAfter(disk, string(link), string(target)) {
      t.Error("repeating the proof changed the answers")
    }
    disk.files[string(missing)] = "present"
    if program.InputsAreCurrent(disk) || program.InputsAreCurrentAfter(disk, string(missing)) {
      t.Error("a failed source read succeeded without invalidating reuse")
    }
    delete(disk.files, string(missing))
    disk.files[string(target)] = "different"
    observer := program.inputObserver
    if sameObserver {
      observer = program.sourceInputs
    }
    observer.ReadFile(target)
    disk.files[string(target)] = "a"
    if _, ok := program.CompilerObservations(); ok || program.InputsAreCurrent(disk) || program.InputsAreCurrentAfter(disk, string(target)) {
      t.Errorf("conflicting source reads authorized reuse, same observer=%t", sameObserver)
    }
  }
}
