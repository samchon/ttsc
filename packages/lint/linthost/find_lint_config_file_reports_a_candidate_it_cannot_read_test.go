package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestFindLintConfigFileReportsACandidateItCannotRead verifies that the search
// for the config does not climb past a candidate the system refuses to read.
//
// The climb would check the project by the rules of a farther config, without a
// word. The descriptor factory refuses the same candidate, in
// `test_lint_descriptor_refuses_a_config_candidate_it_cannot_read`.
//
//  1. Write a config into the parent folder.
//  2. Start below a folder that is missing and below a path that is a file:
//     nothing can stand there, so the parent's config is found.
//  3. Start below a name with a NUL byte, which every system refuses, and
//     require an error with the path of the first candidate.
//
// @evidence contracts/testing.md#behavioral-verification findLintConfigFile returns the parent's config for the two absent places and an error with the candidate's path for the unreadable one. Before the repair it returned the parent's config there too.
// @evidence contracts/testing.md#independent-expectations The operating systems define the outcomes: nothing stands below a missing folder or a file, while a path with a NUL byte is refused before the file system can tell. The paths are written out by the test.
// @evidence contracts/testing.md#distinguishing-cases A missing folder and a file on the path, which POSIX systems report in two ways, contrast with a refused name.
// @evidence contracts/testing.md#execution-ownership This Go entry clears the launcher's origin and calls the search in process over a temporary folder. It evaluates no config.
func TestFindLintConfigFileReportsACandidateItCannotRead(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := t.TempDir()
  config := filepath.Join(root, "lint.config.json")
  writeFile(t, config, `{"rules":{}}`)
  writeFile(t, filepath.Join(root, "file"), "")

  for _, name := range []string{"missing", "file"} {
    found, err := findLintConfigFile(root, filepath.Join(root, name, "tsconfig.json"))
    if err != nil || found != config {
      t.Errorf("%s: found %q, %v", name, found, err)
    }
  }

  refused := filepath.Join(root, "re\x00fused")
  found, err := findLintConfigFile(root, filepath.Join(refused, "tsconfig.json"))
  want := "cannot read lint config file " + filepath.Join(refused, "lint.config.json") + ": "
  if found != "" || err == nil || !strings.Contains(err.Error(), want) {
    t.Errorf("refused: found %q, %v", found, err)
  }
}
