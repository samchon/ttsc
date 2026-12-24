package driver

import (
  "fmt"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// askedDisk counts the files whose existence or text it was asked for.
type askedDisk struct {
  vfs.FS
  asked map[shimtspath.RootedFilePath]int
}

func (d askedDisk) FileExists(file shimtspath.RootedFilePath) bool {
  d.asked[file]++
  return d.FS.FileExists(file)
}

func (d askedDisk) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  d.asked[file]++
  return d.FS.ReadFile(file)
}

// TestInputReplayAsksTheEditedFilesFirst verifies that an edit which moved a
// text is refused by its own file.
//
// The replay stops at the first difference. In the order of a map it reaches
// the edited file after half of the project on average, and reads the others for
// a Program that is loaded anyway (samchon/ttsc#2773).
//
//  1. Record a text and forty absent files for a Program.
//  2. Move the text and name it as edited: the replay refuses and asks no other
//     file.
//  3. Name it without a change, and name a file the Program never read: the
//     Program is kept, and only after every file was asked.
//  4. Name the unmoved text while another file appeared: the replay refuses.
//
// @evidence contracts/testing.md#behavioral-verification The replay runs over a disk that counts what it is asked.
// @evidence contracts/testing.md#independent-expectations The authored change decides the answer, and forty other files make an accidental order that asks none of them unlikely in every run.
// @evidence contracts/testing.md#distinguishing-cases A moved, an unmoved and an unknown edited file stand beside a change nobody named.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a disk in memory; it starts no process.
func TestInputReplayAsksTheEditedFilesFirst(t *testing.T) {
  base := shimtspath.NormalizePath(t.TempDir())
  name := func(file string) shimtspath.RootedFilePath { return shimtspath.RootedFilePath(base + "/" + file) }
  for _, step := range []struct {
    name, moved, edited string
    kept, wholly        bool
  }{
    {name: "the edited text moved", moved: "a.ts", edited: "a.ts"},
    {name: "the edited text is the same", edited: "a.ts", kept: true, wholly: true},
    {name: "the edited file was never read", edited: "unknown.ts", kept: true, wholly: true},
    {name: "another file moved", moved: "none7.ts", edited: "a.ts"},
  } {
    disk := newLinkedDisk(base)
    counted := askedDisk{FS: disk, asked: map[shimtspath.RootedFilePath]int{}}
    program := &Program{
      inputObserver: newInputObservationFS(counted),
      plugins:       linkedPluginState{cwd: base, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()},
    }
    program.inputObserver.ReadFile(name("a.ts"))
    for index := range 40 {
      program.inputObserver.FileExists(name(fmt.Sprintf("none%d.ts", index)))
    }
    if step.moved != "" {
      disk.files[string(name(step.moved))] = "moved"
    }
    clear(counted.asked)
    if kept := program.InputsAreCurrent(counted, string(name(step.edited))); kept != step.kept {
      t.Errorf("%s: the Program is kept=%t, want %t", step.name, kept, step.kept)
    }
    delete(counted.asked, name("a.ts"))
    if others := len(counted.asked); step.moved == step.edited && others != 0 || step.wholly && others != 40 {
      t.Errorf("%s: %d other files were asked", step.name, others)
    }
  }
}
