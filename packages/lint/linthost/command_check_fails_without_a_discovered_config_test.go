package linthost

import (
  "bytes"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandCheckFailsWithoutADiscoveredConfig verifies that a check whose
// lint entry relies on discovery fails when the project has no lint config.
//
// A package-discovered `@ttsc/lint` reaches the command with an empty entry, so
// discovery decides the rules. Without a config the command must fail the
// check and name the remedy rather than lint the project with no rules.
//
//  1. Check a clean project with a config, then remove the config.
//  2. Check the same project and entry again.
//  3. Require status 0 first, then status 2 with the remedy on stderr.
//
// @evidence contracts/testing.md#behavioral-verification RunCheckWithIO receives the empty lint entry a discovered package produces; the configured run passes and the unconfigured run returns status 2 naming both config names and `configFile`, with silent stdout.
// @evidence contracts/testing.md#independent-expectations A required config that is absent is a configuration error, which the check command reports as status 2; the remedy terms are the supported config names and the explicit option.
// @evidence contracts/testing.md#distinguishing-cases The configured control on the same clean source shows the failure comes from the missing config, not from the project or the entry.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the check entry point in process on a temporary project. LoadRuleConfig units own the message's search origins; `utility/lint-transport` shows the installed launcher returning a lint config failure's status.
func TestCommandCheckFailsWithoutADiscoveredConfig(t *testing.T) {
  runBesideOthers(t)
  root := seedCommandLintCorpusProject(t, `{ "rules": { "no-var": "error" } }`, "export const value = \"no-config\";\n")
  check := func() (int, string, string) {
    var stdout, stderr bytes.Buffer
    status := RunCheckWithIO([]string{
      "--cwd", root, "--plugins-json", lintManifest(t), "--noEmit",
    }, &stdout, &stderr)
    return status, stdout.String(), stderr.String()
  }

  if status, stdout, stderr := check(); status != 0 || stdout != "" {
    t.Fatalf("configured check: status=%d stdout=%q stderr=%s", status, stdout, stderr)
  }
  if err := os.Remove(filepath.Join(root, "lint.config.json")); err != nil {
    t.Fatal(err)
  }
  status, stdout, stderr := check()
  if status != 2 || stdout != "" {
    t.Fatalf("unconfigured check: status=%d stdout=%q stderr=%s", status, stdout, stderr)
  }
  for _, remedy := range []string{"lint.config.", "ttsc-lint.config.", "configFile"} {
    if !strings.Contains(stderr, remedy) {
      t.Errorf("unconfigured check stderr should name %q, got %s", remedy, stderr)
    }
  }
}
