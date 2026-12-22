package paths_test

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandChecksAndBuildsAProject verifies what the paths command writes to
// disk: nothing for a check, and JavaScript with relative specifiers for a
// build.
//
// 1. Check a project that imports through an alias and has an outDir.
// 2. Require empty streams and no output directory.
// 3. Build the same project and read the emitted entry.
//
// @evidence contracts/testing.md#behavioral-verification check --quiet ends with status zero, empty streams and no dist. build --emit --quiet ends the same way, and dist/main.js requires "./lib/message.js" and no longer names @lib/message.
// @evidence contracts/testing.md#independent-expectations The authored mapping of @lib/* to src/lib/* and the JavaScript output suffix give the literal relative specifier without the rewriter.
// @evidence contracts/testing.md#distinguishing-cases The same project and outDir serve both commands, so an emitting check leaves dist behind. The emitted JavaScript is read, not run; tests/test-e2e owns its runtime, and the specifier-form case owns the returned source.
// @evidence contracts/testing.md#execution-ownership utility.RunCommandWithIO, the dispatch the standalone main delegates to, runs in the Go test process with the linked paths plugin over a temporary project. No binary or child process is started.
func TestCommandChecksAndBuildsAProject(t *testing.T) {
  root := seedPathsProject(t)
  args := []string{"--cwd=" + root, "--tsconfig=" + filepath.Join(root, "tsconfig.json"), "--plugins-json=" + pathsManifest(t), "--quiet"}

  code, stdout, stderr := runCommand(append([]string{"check"}, args...)...)
  if code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("check: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  if _, err := os.Stat(filepath.Join(root, "dist")); !os.IsNotExist(err) {
    t.Fatalf("check wrote the output directory: %v", err)
  }

  code, stdout, stderr = runCommand(append([]string{"build", "--emit"}, args...)...)
  if code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("build: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  js := readFile(t, filepath.Join(root, "dist", "main.js"))
  if strings.Contains(js, "@lib/message") || !strings.Contains(js, `require("./lib/message.js")`) {
    t.Fatalf("build output did not rewrite paths:\n%s", js)
  }
}
