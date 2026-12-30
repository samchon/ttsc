package main

import (
  "errors"
  "os"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestIgnoredMembershipLeavesThePlaceOfAProjectOut verifies a rule on the
// project's own folder marks none of its sources, while a rule on one of them
// does, and that the session notices the change between the two
// (samchon/ttsc#2769).
//
// A project checked out below an ignored folder would otherwise have every
// source marked, though nobody chose to ignore any of them.
//
//  1. Ignore the project's folder, and require unmarked sources and unmoved rules.
//  2. Ignore a source in it instead, and require the move and the mark.
//
// @evidence contracts/testing.md#behavioral-verification The production membership answers, observes the edited rule file and answers again.
// @evidence contracts/testing.md#independent-expectations The text of .gitignore states what is ignored in each step.
// @evidence contracts/testing.md#distinguishing-cases Git names the source in both steps, and only the folder's own mark tells them apart. How the question is put belongs to TestGitIgnorePassesOverARuleOnTheProjectsFolder in internal/graph.
// @evidence contracts/testing.md#execution-ownership In-process Go unit; the test answers for Git and no process starts.
func TestIgnoredMembershipLeavesThePlaceOfAProjectOut(t *testing.T) {
  owner, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  if err := os.Mkdir(filepath.Join(owner, ".git"), 0o755); err != nil {
    t.Fatal(err)
  }
  project, rules := filepath.Join(owner, "scratch"), filepath.Join(owner, ".gitignore")
  source := filepath.Join(project, "index.ts")
  writeGraphFile(t, source, "export {};\n")
  writeGraphFile(t, rules, "scratch\n")
  membership := newIgnoredMembership(project)
  membership.environment = nil
  membership.git = func(arguments []string, input string) ([]byte, error) {
    if !slices.Contains(arguments, "check-ignore") {
      return nil, errors.New("exit status 1")
    }
    content, err := os.ReadFile(rules)
    if err != nil {
      t.Fatal(err)
    }
    if string(content) == "scratch\n" {
      return []byte(input), nil
    }
    return []byte(source + "\x00"), nil
  }
  built := &graph.Graph{Nodes: map[string]*graph.Node{"source": {File: source}}}
  if ignored := membership.answer(built, true); ignored[source] {
    t.Error("the place of a project marks its sources")
  }
  if membership.moved(&diskWitness{}) {
    t.Error("an unmoved rule on the project's folder was judged differently")
  }
  writeGraphFile(t, rules, "scratch/index.ts\n")
  if !membership.moved(&diskWitness{}) {
    t.Error("a source stayed unmarked after a rule selected it instead of the folder")
  }
  if ignored := membership.answer(built, true); !ignored[source] {
    t.Error("a rule inside the project marks nothing")
  }
}
