package linthost

import (
  "errors"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "strings"
  "testing"
)

// TestCommandsRefuseARemovedWorkingDirectory verifies that a process whose
// working directory is gone fails with a cause and takes no other directory.
//
// A shell keeps standing in a directory another program has deleted. A relative
// project path has no base there, and an empty one would silently become the
// root of the volume.
//
//  1. Give the shared flag parser a directory that cannot be resolved.
//  2. Stand in a directory and remove it.
//  3. Resolve the default and a relative directory, transform a file, evaluate a
//     config of each kind and ask for the folder of the config cache.
//
// @evidence contracts/testing.md#behavioral-verification The flag parser, the directory resolver, the transform command, both config evaluators and the selection of the cache folder are called without a usable working directory, and each returns its refusal.
// @evidence contracts/testing.md#independent-expectations Linux has no answer to getcwd for a removed directory, so no path may be returned, and the messages name the option or the directory that failed. macOS keeps answering the old path, so the project is the removed one and its tsconfig.json cannot be read.
// @evidence contracts/testing.md#distinguishing-cases The default directory and a relative --cwd fail with separate messages, and an absolute --cwd needs no working directory.
// @evidence contracts/testing.md#execution-ownership The test owns the working directory of this process while it runs alone. Windows does not remove a directory somebody stands in, so only the injected failure runs there.
func TestCommandsRefuseARemovedWorkingDirectory(t *testing.T) {
  runAlone(t)
  unresolved := errors.New("no directory")
  if opts, err := parseSubcommandFlagsWithDirectory("check", nil, nil, nil, func(string) (string, error) {
    return "", unresolved
  }); opts != nil || !errors.Is(err, unresolved) {
    t.Errorf("flags without a directory: %+v, %v", opts, err)
  }
  if runtime.GOOS == "windows" {
    return
  }

  absolute := t.TempDir()
  removed := t.TempDir()
  physical := realProjectPath(removed)
  t.Chdir(removed)
  if err := os.Remove(removed); err != nil {
    t.Fatal(err)
  }
  refusal := "@ttsc/lint: cwd: "
  requests := []struct{ override, resolved, refusal string }{
    {"", "", refusal},
    {"project", "", "@ttsc/lint: --cwd: "},
    {absolute, absolute, ""},
  }
  if runtime.GOOS == "darwin" {
    refusal = "Cannot read file '" + physical + "/tsconfig.json'"
    requests[0].resolved, requests[0].refusal = physical, ""
    requests[1].resolved, requests[1].refusal = filepath.Join(physical, "project"), ""
  }
  for _, request := range requests {
    resolved, err := resolveCwd(request.override)
    if resolved != request.resolved || (err == nil) != (request.refusal == "") || (err != nil && !strings.HasPrefix(err.Error(), request.refusal)) {
      t.Errorf("--cwd %q: %q, %v", request.override, resolved, err)
    }
  }
  var stderr strings.Builder
  if code := fixtureProcess.transformFile([]string{"--file", "main.ts"}, io.Discard, &stderr, nil); code != 2 || !strings.Contains(stderr.String(), refusal) {
    t.Errorf("transform: code %d, %q", code, stderr.String())
  }
  if found := configDependencyRealpath("lint.config.js"); found != nil {
    t.Errorf("a config without a directory has the physical path %q", *found)
  }
  start := func(*exec.Cmd) error {
    t.Error("a config without a directory started a process")
    return nil
  }
  if _, err := loadScriptConfigEvaluationWithin("lint.config.js", "", start); err == nil || !strings.Contains(err.Error(), "no private temporary directory for script config lint.config.js") {
    t.Errorf("a script config: %v", err)
  }
  if _, err := loadTypeScriptConfigEvaluationWithin("lint.config.ts", "", start); err == nil || !strings.Contains(err.Error(), "create config loader tempdir: ") {
    t.Errorf("a typed config: %v", err)
  }
  if folder := configEvaluationsIn(absolute).directory("lint.config.ts"); folder != "" {
    t.Errorf("the config cache lies in %q", folder)
  }
}
