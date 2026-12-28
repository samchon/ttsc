package strip_test

import (
  "path/filepath"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/strip/test/internal/shared"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestConfigRejectsUnusableConfigFiles verifies that the strip driver names the
// problem when a plugin entry or a config file supplies no strip configuration.
//
// Falling back to the built-in defaults on any of these would strip calls the
// author never listed, so each shape must fail loudly. That includes the inline
// options former versions accepted and two config files left in one directory. A
// JSON file saved with a UTF-8 byte order mark by a Windows editor must still
// load.
//
//  1. Pass options and an unknown key on the plugin entry, and a blank and a non-string configFile.
//  2. Point configFile at an unsupported extension, a missing file, a directory, malformed JSON and JSON values that are not objects, and compare the inputs each failure reports.
//  3. Discover from a directory with two candidates.
//  4. Load a JSON config that begins with a byte order mark, and an entry without any config.
//
// @evidence contracts/testing.md#behavioral-verification The real loader refuses calls, statements and foo as unsupported keys, naming each and strip.config, and refuses a blank and a non-string configFile, an unsupported extension, a missing file, malformed JSON, array and string JSON and a directory with two candidates, each with its own error text. A BOM-prefixed JSON object loads with its literal calls, and a clean entry without a config loads.
// @evidence contracts/testing.md#independent-expectations The expectations are the documented failure phrases of the config contract and the literal calls list of the authored BOM fixture; nothing is derived from the loader's own output.
// @evidence contracts/testing.md#distinguishing-cases Every row differs from an accepted entry in one member or one file. The JSON and JS candidates list different calls, so picking either one silently would show no error. The clean entry separates a rejected key from a rejected entry.
// @evidence contracts/testing.md#execution-ownership The loader and native JSON parsing run in the Go test process. Ambiguity ends before a candidate is evaluated, so no JavaScript or TypeScript config starts Node.
func TestConfigRejectsUnusableConfigFiles(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  root := pathidentity.Real(shared.SeedProject(t, map[string]string{
    "strip.config.yaml":           "calls: []\n",
    "broken.json":                 `{"calls":`,
    "array.json":                  `[]`,
    "string.json":                 `"calls"`,
    "ambiguous.json/child":        "",
    "bom.json":                    "\xef\xbb\xbf" + `{"calls":["bom.trace"]}`,
    "ambiguous/strip.config.json": `{"calls":["a"]}`,
    "ambiguous/strip.config.js":   `module.exports = { calls: ["b"] };`,
  }))
  tsconfig := filepath.Join(root, "tsconfig.json")

  for label, testCase := range map[string]struct {
    entry map[string]any
    wants []string
    // reports is what a host keeps the failure by.
    reports string
  }{
    "inline calls":          {map[string]any{"calls": []any{"console.log"}}, []string{"unsupported key", `"calls"`, "strip.config"}, ""},
    "inline statements":     {map[string]any{"statements": []any{"debugger"}}, []string{"unsupported key", `"statements"`, "strip.config"}, ""},
    "unknown key":           {map[string]any{"foo": "bar"}, []string{"unsupported key", `"foo"`, "strip.config"}, ""},
    "blank configFile":      {map[string]any{"configFile": "  "}, []string{"must be a non-empty string path"}, ""},
    "non-string configFile": {map[string]any{"configFile": 1}, []string{"must be a non-empty string path"}, ""},
    "unsupported extension": {map[string]any{"configFile": "strip.config.yaml"}, []string{"unsupported config file extension"}, ""},
    "missing file":          {map[string]any{"configFile": "absent.json"}, []string{"read config file"}, "input absent.json, no hash, no path"},
    "unreadable file":       {map[string]any{"configFile": "ambiguous.json"}, []string{"read config file"}, "input ambiguous.json"},
    "malformed json":        {map[string]any{"configFile": "broken.json"}, []string{"parse config file"}, "input broken.json, hash, path"},
    "array json":            {map[string]any{"configFile": "array.json"}, []string{"must export an object"}, "input array.json, hash, path"},
    "string json":           {map[string]any{"configFile": "string.json"}, []string{"must export an object"}, "input string.json, hash, path"},
  } {
    testCase.entry["transform"] = "@ttsc/strip"
    reports := ""
    proof := func(kind string) func(string, *string) {
      return func(_ string, value *string) {
        if value == nil {
          kind = "no " + kind
        }
        reports += ", " + kind
      }
    }
    _, err := stripLoadStripConfigMapWithReporters(
      testCase.entry, root, tsconfig,
      func(file string) { reports += "input " + filepath.Base(file) }, proof("hash"), proof("path"),
      func() { reports += ", incomplete" },
    )
    if reports != testCase.reports {
      t.Errorf("%s: reported %q, want %q", label, reports, testCase.reports)
    }
    for _, want := range testCase.wants {
      if err == nil || !strings.Contains(err.Error(), want) {
        t.Errorf("%s: error = %v, want it to contain %q", label, err, want)
      }
    }
  }
  clean := map[string]any{"transform": "@ttsc/strip"}
  if _, err := stripLoadStripConfigMap(clean, filepath.Join(root, "ambiguous"), ""); err == nil || !strings.Contains(err.Error(), "multiple strip config files") {
    t.Errorf("two candidates: error = %v", err)
  }

  config, err := stripLoadStripConfigMap(map[string]any{"configFile": "bom.json"}, root, tsconfig)
  if err != nil {
    t.Fatalf("BOM-prefixed JSON failed to load: %v", err)
  }
  if calls, ok := config["calls"].([]any); !ok || len(calls) != 1 || calls[0] != "bom.trace" {
    t.Fatalf("unexpected BOM config calls: %#v", config["calls"])
  }
  if _, err := stripLoadStripConfigMap(clean, root, tsconfig); err != nil {
    t.Fatalf("an entry without a config: %v", err)
  }
}
