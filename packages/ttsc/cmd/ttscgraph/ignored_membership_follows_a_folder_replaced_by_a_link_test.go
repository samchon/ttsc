package main

import (
  "errors"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestIgnoredMembershipFollowsAFolderReplacedByALink verifies a source is
// judged at the place it has now, although neither its name nor its text moved.
//
// Git judges a file where it lies. A folder above a source that becomes a link
// therefore changes the answer without an edit to any rule or source
// (samchon/ttsc#2500).
//
//  1. Ask about a source in a plain folder, and again without a change.
//  2. Replace the folder by a link to one that Git ignores, and require the move,
//     the mark, and a record another process confirms.
//  3. Point the link at a third folder with the same answer: the source has
//     another path, so the record moved for both (samchon/ttsc#2750).
//
// @evidence contracts/testing.md#behavioral-verification The production membership answers over real folders and links, and a second membership judges its record.
// @evidence contracts/testing.md#independent-expectations The test ignores exactly what lies below the shared folder, so the place alone decides.
// @evidence contracts/testing.md#distinguishing-cases A plain folder, a link with another answer and a link with the same one tell a comparison of names, of answers and of places apart.
// @evidence contracts/testing.md#execution-ownership In-process Go unit; the test answers for Git and no process starts. Windows skips the links where the account may not create them.
func TestIgnoredMembershipFollowsAFolderReplacedByALink(t *testing.T) {
  // macOS links its temporary directory, which would be observed itself.
  owner, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  if err := os.Mkdir(filepath.Join(owner, ".git"), 0o755); err != nil {
    t.Fatal(err)
  }
  const source = "export {};\n"
  folder, shared := filepath.Join(owner, "src", "part"), filepath.Join(owner, "shared")
  named := filepath.Join(folder, "deep", "index.ts")
  writeGraphFile(t, named, source)
  writeGraphFile(t, filepath.Join(shared, "deep", "index.ts"), source)
  asked := 0
  membership := ignoredMembership{
    read: os.ReadFile,
    git: func(arguments []string, input string) ([]byte, error) {
      if !slices.Contains(arguments, "check-ignore") {
        return nil, errors.New("exit status 1")
      }
      asked++
      if !strings.HasPrefix(input, shared) {
        return nil, errors.New("exit status 1")
      }
      return []byte(input), nil
    },
  }
  built := &graph.Graph{Nodes: map[string]*graph.Node{"source": {File: named}}}
  if ignored := membership.answer(built, true); ignored[named] {
    t.Error("a source of a plain folder was ignored")
  }
  if membership.moved(&diskWitness{}) || asked != 1 {
    t.Errorf("an unmoved folder was asked about %d times, want 1", asked)
  }

  if err := os.RemoveAll(folder); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(shared, folder); err != nil {
    if runtime.GOOS == "windows" {
      t.Skipf("this account may not create symbolic links: %v", err)
    }
    t.Fatal(err)
  }
  if !membership.moved(&diskWitness{}) {
    t.Error("a source at another place kept the answer of the old one")
  }
  if ignored := membership.answer(built, true); !ignored[named] {
    t.Error("a source behind the new link is not judged at its place")
  }
  if membership.moved(&diskWitness{}) {
    t.Error("an unmoved link was judged differently")
  }
  successor := ignoredMembership{git: membership.git, read: membership.read}
  if !successor.confirm(membership.files, membership.folders) {
    t.Error("another process refused the record of an unmoved link")
  }

  writeGraphFile(t, filepath.Join(shared+"-next", "deep", "index.ts"), source)
  if err := os.Remove(folder); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(shared+"-next", folder); err != nil {
    t.Fatal(err)
  }
  if !membership.moved(&diskWitness{}) {
    t.Error("a source kept its old path because Git answers the same for the new one")
  }
  if successor.confirm(membership.files, membership.folders) {
    t.Error("another process took over the old path of a source")
  }
}
