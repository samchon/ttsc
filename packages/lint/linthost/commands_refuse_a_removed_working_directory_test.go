package linthost

import (
  "errors"
  "io"
  "os"
  "os/exec"
  "runtime"
  "strings"
  "testing"
)

// TestCommandsRefuseARemovedWorkingDirectory verifies that a process whose
// working directory is gone fails with that cause.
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
// @evidence contracts/testing.md#independent-expectations getcwd has no answer for a removed directory, so no path may be returned. The messages name the option or the directory that failed.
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
  t.Chdir(removed)
  if err := os.Remove(removed); err != nil {
    t.Fatal(err)
  }
  for _, request := range []struct{ override, resolved, refusal string }{
    {"", "", "@ttsc/lint: cwd: "},
    {"project", "", "@ttsc/lint: --cwd: "},
    {absolute, absolute, ""},
  } {
    resolved, err := resolveCwd(request.override)
    if resolved != request.resolved || (err == nil) != (request.refusal == "") || (err != nil && !strings.HasPrefix(err.Error(), request.refusal)) {
      t.Errorf("--cwd %q: %q, %v", request.override, resolved, err)
    }
  }
  var stderr strings.Builder
  if code := fixtureProcess.transformFile([]string{"--file", "main.ts"}, io.Discard, &stderr, nil); code != 2 || !strings.HasPrefix(stderr.String(), "@ttsc/lint: cwd: ") {
    t.Errorf("transform: code %d, %q", code, stderr.String())
  }
  if physical := configDependencyRealpath("lint.config.js"); physical != nil {
    t.Errorf("a config without a directory has the physical path %q", *physical)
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
