package driver

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// Verifies that a change in path identity invalidates even matching
// filesystem answers. One recorded spelling can cover two names (#3518).
//
//  1. Record two missing names that differ only in case.
//  2. Count lookups on a second disk with the same policy.
//  3. Switch policies and expose a file at the formerly folded spelling.
//  4. Require rejection before any path lookup in either direction.
//
// @evidence contracts/testing.md#behavioral-verification Both Program replay methods use a memory filesystem that counts file requests.
// @evidence contracts/testing.md#independent-expectations A folded miss cannot prove the upper spelling stayed absent on a sensitive disk. Folding two formerly distinct names also changes identity.
// @evidence contracts/testing.md#distinguishing-cases Both policies are tested with and without a change and a hint. TestInputReplayUsesObservedSpelling checks edit order under a stable policy.
// @evidence contracts/testing.md#execution-ownership Go discovers this in-package unit. The two disk policies are independent of the host volume.
func TestInputReplayRequiresTheRecordedCasePolicy(t *testing.T) {
  root := tspath.NormalizePath(t.TempDir())
  lower := tspath.RootedFilePath(root + "/missing.ts")
  upper := tspath.RootedFilePath(root + "/MISSING.ts")
  for _, folds := range []bool{false, true} {
    program := &Program{inputObserver: inputledger.New(&memoryFS{folds: folds})}
    program.inputObserver.FileExists(lower)
    program.inputObserver.FileExists(upper)
    for _, next := range []bool{false, true} {
      disk := &memoryFS{folds: next}
      if folds && !next {
        disk.files = map[string]string{string(upper): "export {};"}
      }
      counted := askedDisk{FS: disk, asked: map[tspath.RootedFilePath]int{}}
      plain := program.InputsAreCurrent(counted)
      hinted := program.InputsAreCurrentAfter(counted, string(upper))
      if folds != next {
        if plain || hinted || len(counted.asked) != 0 {
          t.Errorf("case policy changed from folds=%t to folds=%t, plain=%t hinted=%t asked=%v", folds, next, plain, hinted, counted.asked)
        }
        continue
      }
      // Each replay asks once per recorded name. A folding disk recorded
      // only the first spelling, even when the hint names the second.
      wantUpper := 2
      if folds {
        wantUpper = 0
      }
      if !plain || !hinted || counted.asked[lower] != 2 || counted.asked[upper] != wantUpper {
        t.Errorf("unchanged case policy folds=%t, plain=%t hinted=%t asked=%v", folds, plain, hinted, counted.asked)
      }
    }
  }
}
