package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestLoadRuleConfigRejectsMissingDiscoveredConfig verifies that an empty Config map with no
// lint config file present produces a clear error rather than a silent empty config.
//
// An empty Config map triggers auto-discovery; if no lint.config.* or ttsc-lint.config.* file
// exists, the engine would run with zero rules and silently pass every project. The error must
// point the user at creating a config file or setting "configFile".
//
// 1. Write only a tsconfig.json in the temp dir (no lint config file).
// 2. Call LoadRuleConfig with an empty Config map.
// 3. Require the "lint.config", "ttsc-lint.config" and "configFile" remedies.
//
// @evidence contracts/testing.md#behavioral-verification LoadRuleConfig rejects missing automatic discovery and identifies both supported configuration names and the explicit configFile alternative.
// @evidence contracts/testing.md#independent-expectations A missing required lint config must not silently run an empty rule set; the literal remediation terms establish user-facing diagnostic meaning.
// @evidence contracts/testing.md#distinguishing-cases Owns a tsconfig-only tree with no candidate; a co-located recognized config is the positive counterpart.
// @evidence contracts/testing.md#execution-ownership This discoverable Go entry owns the case described above. A temporary tsconfig-only tree reaches LoadRuleConfig directly in-process; the error and literal remediation vocabulary establish missing-config handling without any child evaluator.
func TestLoadRuleConfigRejectsMissingDiscoveredConfig(t *testing.T) {
  dir := t.TempDir()
  writeFile(t, filepath.Join(dir, "tsconfig.json"), "{}")

  _, err := LoadRuleConfig(&PluginEntry{
    Config: map[string]any{},
  }, dir, "tsconfig.json")
  if err == nil {
    t.Fatal("expected missing lint config to fail")
  }
  for _, remedy := range []string{"no lint.config.", "ttsc-lint.config.", "configFile"} {
    if !strings.Contains(err.Error(), remedy) {
      t.Errorf("missing config error should include %q, got %v", remedy, err)
    }
  }
}
