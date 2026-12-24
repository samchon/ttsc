package strip_test

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandChecksAndBuildsAProject verifies what the strip command writes to
// disk: nothing for a check, and JavaScript without the removed statements for a
// build.
//
// 1. Check a project whose source holds both default targets.
// 2. Require empty streams and no JavaScript beside the source or in outDir.
// 3. Build it quietly, then verbosely.
// 4. Read the emitted file and the reported plugin count.
//
// @evidence contracts/testing.md#behavioral-verification check --quiet ends with status zero, empty streams and neither src/main.js nor dist. build --emit --quiet ends the same way, and dist/main.js keeps "ok" without debugger or console.log. Verbose mode reports plugins=1 emit=true.
// @evidence contracts/testing.md#independent-expectations The documented defaults remove debugger statements and console.log calls. The fixture's text gives the forbidden and the retained fragments.
// @evidence contracts/testing.md#distinguishing-cases The same project and outDir serve both commands, so an emitting check leaves a file behind. The retained literal keeps an emptied output from passing. Policies other than the default are owned by the configuration case.
// @evidence contracts/testing.md#execution-ownership utility.RunCommandWithIO, the entry the sidecar's main delegates to, runs in the Go test process over a temporary project. No binary is built, and tests/test-e2e owns the installed package.
func TestCommandChecksAndBuildsAProject(t *testing.T) {
  root := seedStripProject(t, true)
  args := []string{"--cwd=" + root, "--tsconfig=" + filepath.Join(root, "tsconfig.json"), "--plugins-json=" + stripManifest(t)}

  code, stdout, stderr := runPlugin(t, append([]string{"check", "--quiet"}, args...)...)
  if code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("check: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  for _, output := range []string{filepath.Join("src", "main.js"), "dist"} {
    if _, err := os.Stat(filepath.Join(root, output)); !os.IsNotExist(err) {
      t.Fatalf("check wrote %s: %v", output, err)
    }
  }

  code, stdout, stderr = runPlugin(t, append([]string{"build", "--emit", "--quiet"}, args...)...)
  if code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("build: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  js := readFile(t, filepath.Join(root, "dist", "main.js"))
  if strings.Contains(js, "debugger") || strings.Contains(js, "console.log") || !strings.Contains(js, `"ok"`) {
    t.Fatalf("build output:\n%s", js)
  }

  code, stdout, stderr = runPlugin(t, append([]string{"build", "--emit", "--verbose"}, args...)...)
  if code != 0 || stderr != "" || !strings.Contains(stdout, "plugins=1 emit=true") {
    t.Fatalf("verbose build: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
}
