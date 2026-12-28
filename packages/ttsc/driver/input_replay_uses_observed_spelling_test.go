package driver

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestInputReplayUsesObservedSpelling verifies that an edited name changes
// only replay order, even when the disk returns that name as its realpath
// (#3507).
//
//  1. Read a source and a second file under both case policies.
//  2. Repeat hints in another case before and after changing the source.
//  3. Read a link and hint its target before and after reading it directly.
//  4. Redirect only the link to another file with equal text.
//
// @evidence contracts/testing.md#behavioral-verification Both Program replay methods query a counting memory disk that reports lexical realpaths and explicit links.
// @evidence contracts/testing.md#independent-expectations The authored names, targets and text determine the observed questions and when a load is required.
// @evidence contracts/testing.md#distinguishing-cases A case variant can be another file. A link target can be only an index entry or a separate compiler question.
// @evidence contracts/testing.md#execution-ownership Go discovers this driver unit directly. It needs no native case policy or link privileges.
func TestInputReplayUsesObservedSpelling(t *testing.T) {
  root := tspath.NormalizePath(t.TempDir())
  file := func(name string) tspath.RootedFilePath { return tspath.RootedFilePath(root + "/" + name) }
  lower, upper, other := file("a.ts"), file("A.ts"), file("b.ts")
  for _, folds := range []bool{true, false} {
    disk := newLinkedDisk(root)
    disk.folds = folds
    counted := askedDisk{FS: disk, asked: map[tspath.RootedFilePath]int{}}
    program := &Program{inputObserver: inputledger.New(disk)}
    program.inputObserver.ReadFile(lower)
    program.inputObserver.ReadFile(other)
    if !folds {
      disk.files[string(upper)] = "distinct"
      program.inputObserver.ReadFile(upper)
    }
    if !program.InputsAreCurrent(disk) {
      t.Fatal("plain replay rejected the recorded names")
    }
    edits := []string{string(file("unknown.ts")), string(upper), string(upper), string(lower)}
    if !program.InputsAreCurrentAfter(counted, edits...) {
      t.Errorf("case hint changed the replay result, folds=%t", folds)
    }
    wantUpper := 1
    if folds {
      wantUpper = 0
    }
    if counted.asked[lower] != 1 || counted.asked[upper] != wantUpper || counted.asked[other] != 1 || len(counted.asked) != 2+wantUpper {
      t.Errorf("folds=%t replayed %v", folds, counted.asked)
    }
    clear(counted.asked)
    disk.files[string(lower)] = "changed"
    if program.InputsAreCurrentAfter(counted, edits...) || counted.asked[lower] != 1 || counted.asked[upper] != wantUpper || counted.asked[other] != 0 {
      t.Errorf("folds=%t failed to reject by the recorded source, asked %v", folds, counted.asked)
    }
  }

  disk := newLinkedDisk(root)
  counted := askedDisk{FS: disk, asked: map[tspath.RootedFilePath]int{}}
  program := &Program{inputObserver: inputledger.New(disk)}
  link := file("link.ts")
  program.inputObserver.ReadFile(link)
  if !program.InputsAreCurrentAfter(counted, string(lower)) || counted.asked[lower] != 0 || counted.asked[link] != 1 {
    t.Errorf("a physical index entry added a question, asked %v", counted.asked)
  }
  clear(counted.asked)
  program.inputObserver.ReadFile(lower)
  if !program.InputsAreCurrentAfter(counted, string(lower)) || counted.asked[lower] != 1 || counted.asked[link] != 1 {
    t.Errorf("a separately read target lost its question, asked %v", counted.asked)
  }
  disk.files[string(other)] = disk.files[string(lower)]
  disk.links[string(link)] = string(other)
  if program.InputsAreCurrentAfter(disk, string(lower)) || program.InputsAreCurrent(disk) {
    t.Error("target proof concealed a retargeted link")
  }
}
