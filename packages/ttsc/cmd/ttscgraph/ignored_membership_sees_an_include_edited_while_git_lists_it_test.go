package main

import (
  "errors"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestIgnoredMembershipSeesAnIncludeEditedWhileGitListsIt verifies the
// membership observes the ignore file an included configuration names now, not
// the one it named when Git read it (samchon/ttsc#2409).
//
// Git's answer is the first to name the included file, so an edit between that
// answer and the first observation of the file would go unnoticed forever.
//
//  1. Let Git list a configuration whose include is rewritten right after Git read
//     it, and require a second listing.
//  2. Write the ignore file the include names now, and require the membership to
//     have moved.
//
// @evidence contracts/testing.md#behavioral-verification The production membership answers and observes real files.
// @evidence contracts/testing.md#independent-expectations The included file's two texts decide which ignore file counts, and one edit asks for one more listing.
// @evidence contracts/testing.md#distinguishing-cases A membership that kept the first listing would observe the former ignore file and miss the write.
// @evidence contracts/testing.md#execution-ownership In-process Go unit; the test answers for Git and no process starts.
func TestIgnoredMembershipSeesAnIncludeEditedWhileGitListsIt(t *testing.T) {
  owner, user := t.TempDir(), t.TempDir()
  if err := os.Mkdir(filepath.Join(owner, ".git"), 0o755); err != nil {
    t.Fatal(err)
  }
  source := filepath.Join(owner, "index.ts")
  including, included := filepath.Join(user, ".gitconfig"), filepath.Join(user, "included")
  before, after := filepath.Join(user, "before"), filepath.Join(user, "after")
  writeGraphFile(t, including, "include")
  writeGraphFile(t, included, before)

  lists := 0
  membership := ignoredMembership{
    read: os.ReadFile,
    environment: func(name string) string {
      if name == "HOME" {
        return user
      }
      return ""
    },
    git: func(arguments []string, input string) ([]byte, error) {
      switch {
      case arguments[0] == "var":
        return nil, errors.New("exit status 129")
      case arguments[2] == "config":
        lists++
        named, err := os.ReadFile(included)
        if err != nil {
          t.Fatal(err)
        }
        // The session learns of the file from this answer, already old.
        writeGraphFile(t, included, after)
        return []byte("file:" + including + "\x00include.path\n" + included + "\x00" +
          "file:" + included + "\x00core.excludesfile\n" + string(named) + "\x00"), nil
      }
      if _, err := os.Stat(after); err != nil {
        return nil, errors.New("exit status 1")
      }
      return []byte(input), nil
    },
  }
  built := &graph.Graph{Nodes: map[string]*graph.Node{"source": {File: source}}}
  if ignored := membership.answer(built, true); ignored[source] {
    t.Error("a source was ignored without a rule")
  }
  if lists != 2 {
    t.Errorf("the configuration was listed %d times, want 2", lists)
  }
  if membership.moved(&diskWitness{}) {
    t.Error("unmoved rules judged a source differently")
  }
  writeGraphFile(t, after, "index.ts\n")
  if !membership.moved(&diskWitness{}) {
    t.Error("the ignore file named by the edited include is not observed")
  }
}
