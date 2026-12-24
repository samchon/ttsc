package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestConfigProofsShareTheDirectoriesOfAPath verifies that one check asks once
// where the directories of its config inputs lead, and answers each input as if
// it had asked about the whole path (#2981).
//
//  1. Ask about files, directories, links, missing names and other spellings, and
//     compare each answer with the whole question.
//  2. Turn a directory into a link between two questions of one check. Require the
//     second to take the first one's answer, and the next check to see the link.
//
// @evidence contracts/testing.md#behavioral-verification The memo of a check answers paths of a temporary tree.
// @evidence contracts/testing.md#independent-expectations The fixture chooses where the links lead, and the question without a memo answers every other path.
// @evidence contracts/testing.md#distinguishing-cases Plain, linked, dangling and missing names, a path below a link, another letter case, and a directory that moves inside a check.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls over one temporary tree.
func TestConfigProofsShareTheDirectoriesOfAPath(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  plain, target, link := filepath.Join(root, "plain"), filepath.Join(root, "target"), filepath.Join(root, "link")
  for _, directory := range []string{plain, target} {
    for _, name := range []string{"a.json", "b.json"} {
      writeFile(t, filepath.Join(directory, name), "{}\n")
    }
  }
  linkWorkspaceDirectory(t, link, target)
  dangling, gone := filepath.Join(root, "dangling"), filepath.Join(root, "gone")
  if err := os.Mkdir(gone, 0o755); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, dangling, gone)
  if err := os.Remove(gone); err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() {
    for _, name := range []string{link, dangling, plain} {
      _ = os.Remove(name)
    }
  })

  check := &configProofs{}
  for _, location := range []string{
    filepath.Join(plain, "a.json"), plain, filepath.Join(plain, "missing.json"), filepath.Join(plain, "missing", "a.json"),
    link, filepath.Join(link, "a.json"), filepath.Join(link, "missing.json"), dangling, filepath.Join(dangling, "a.json"),
    strings.ToUpper(filepath.Join(plain, "a.json")), filepath.VolumeName(root) + string(filepath.Separator),
    root + string(filepath.Separator) + "." + string(filepath.Separator) + "plain",
  } {
    if got, want := check.realpath(location), configDependencyRealpath(location); !equalObservedString(got, want) {
      t.Errorf("%s: %v differs from the whole question", location, got)
    }
  }
  if got := check.realpath(filepath.Join(link, "b.json")); got == nil || *got != filepath.Join(target, "b.json") {
    t.Errorf("a file below a link has the path %v", got)
  }

  if err := os.RemoveAll(plain); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, plain, target)
  second := filepath.Join(plain, "b.json")
  if got := check.realpath(second); got == nil || *got != second {
    t.Errorf("one check asked twice where a directory leads: %v", got)
  }
  if got := (&configProofs{}).realpath(second); got == nil || *got != filepath.Join(target, "b.json") {
    t.Errorf("the next check took the answer of the last one: %v", got)
  }
}
