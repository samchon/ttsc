package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestConfigCacheDirIgnoresAnUnmarkedInvocationDirectory verifies that the
// evaluated-config cache stays in TEMP when TEMP lies below an invocation
// directory that is not a project.
//
// A shell started in the home directory placed every Windows temp directory
// inside the invocation directory and turned the cache off.
//
// 1. Run from an unmarked directory whose child is TEMP and observe the cache there.
// 2. Mark the invocation directory and observe that the cache leaves it.
//
// @evidence contracts/testing.md#behavioral-verification Asks the process's config memory for its folder with a redirected TEMP and working directory and asserts the selected cache directory.
// @evidence contracts/testing.md#independent-expectations The fixture defines the invocation directory, TEMP below it and the marker, so the expected cache path follows from the layout.
// @evidence contracts/testing.md#distinguishing-cases An unmarked invocation directory keeps the TEMP cache, and a marked one refuses it.
// @evidence contracts/testing.md#execution-ownership This Go unit redirects only TEMP, TMP, TMPDIR and the working directory through t.Setenv and t.Chdir and launches no process.
func TestConfigCacheDirIgnoresAnUnmarkedInvocationDirectory(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  invocation := filepath.Join(root, "invocation")
  temp := filepath.Join(invocation, "temp")
  project := filepath.Join(root, "project")
  for _, directory := range []string{temp, project} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  if err := os.WriteFile(filepath.Join(project, "tsconfig.json"), []byte("{}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  config := filepath.Join(project, "lint.config.json")
  for _, name := range []string{"TEMP", "TMP", "TMPDIR"} {
    t.Setenv(name, temp)
  }
  t.Chdir(invocation)

  want := filepath.Join(temp, "ttsc-lint-config-cache")
  if got := processConfigEvaluations.directory(config); got != want {
    t.Fatalf("unmarked invocation selected %q, want %q", got, want)
  }
  if err := os.WriteFile(filepath.Join(invocation, "package.json"), []byte("{}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if got := processConfigEvaluations.directory(config); strings.HasPrefix(got, invocation+string(filepath.Separator)) {
    t.Fatalf("marked invocation selected %q inside it", got)
  }
}
