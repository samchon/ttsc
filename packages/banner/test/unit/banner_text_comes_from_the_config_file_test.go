package banner_test

import (
  "path/filepath"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestBannerTextComesFromTheConfigFile verifies which file supplies the banner
// text and what each unusable one reports.
//
// The resolver decides the source of the text before the compiler sees any
// preamble: a "configFile" is relative to the tsconfig, and only an entry
// without that key searches for a file. JSON configs make every decision here,
// because the format of the file does not take part in it.
//
// 1. Reject a "configFile" that is no path or names no banner config.
// 2. Resolve explicit files: a usable one, one with a byte order mark, and each unusable kind, and compare the inputs each one reports.
// 3. Resolve discovered files, and reject an empty search and an ambiguous directory.
//
// @evidence contracts/testing.md#behavioral-verification The banner resolver loads tsconfig-relative and discovered JSON text, accepts a byte order mark and names the reason for a wrong pointer type, a blank pointer, a foreign file name, a missing file, malformed JSON, a value without text, a bare string and empty text. An empty search names every supported suffix and the configFile remedy.
// @evidence contracts/testing.md#independent-expectations Authored texts and literal diagnostics are fixed before the calls. U+FEFF is what Windows editors write before JSON, and malformed text cannot parse.
// @evidence contracts/testing.md#distinguishing-cases cwd differs from the tsconfig directory, so a cwd-relative lookup finds no explicit file. A parent's config is discovered, and two files in the nearer directory are ambiguous. Script and TypeScript configs, whose value reaches the same check, have their own loader cases.
// @evidence contracts/testing.md#execution-ownership The resolver runs in the Go test process over ordinary files. JSON starts neither Node nor ttsx.
func TestBannerTextComesFromTheConfigFile(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  root := t.TempDir()
  project := filepath.Join(root, "project")
  tsconfig := filepath.Join(project, "tsconfig.json")
  shared.WriteFile(t, tsconfig, "{}")

  for _, pointer := range []any{1, " "} {
    if _, err := shared.BannerResolveBannerText(map[string]any{"configFile": pointer}, root, tsconfig); err == nil || !strings.Contains(err.Error(), `"configFile" must be a non-empty string path`) {
      t.Fatalf("configFile %#v: %v", pointer, err)
    }
  }
  // resolve also returns what a host keeps the answer by.
  resolve := func(configFile string) (string, string, error) {
    reports := ""
    proof := func(kind string) func(string, *string) {
      return func(_ string, value *string) {
        if value == nil {
          kind = "no " + kind
        }
        reports += ", " + kind
      }
    }
    text, err := shared.BannerResolveBannerTextWithReporters(
      shared.ConfigLoaderEdge{}, map[string]any{"configFile": configFile}, root, tsconfig,
      func(file string) { reports += "input " + filepath.Base(filepath.Dir(file)) }, proof("hash"), proof("path"),
      func() { reports += ", incomplete" },
    )
    return text, reports, err
  }
  // A directory that wears the name cannot be read, and is there.
  shared.WriteFile(t, filepath.Join(project, "unreadable", "banner.config.json", "child"), "")
  for _, scenario := range []struct{ configFile, failure, reports string }{
    {"other.json", "config file must be named", ""},
    {"missing/banner.config.json", "read config file", "input missing, no hash, no path"},
    {"unreadable/banner.config.json", "read config file", "input unreadable"},
  } {
    if _, reports, err := resolve(scenario.configFile); err == nil || !strings.Contains(err.Error(), scenario.failure) || reports != scenario.reports {
      t.Errorf("%s: reported %q err=%v, want %q and an error with %q", scenario.configFile, reports, err, scenario.reports, scenario.failure)
    }
  }

  for name, scenario := range map[string]struct{ body, text, failure string }{
    "object":      {body: `{"text":"explicit"}`, text: "explicit"},
    "marked":      {body: "\uFEFF{\"text\":\"marked\"}", text: "marked"},
    "malformed":   {body: `not valid json`, failure: "parse config file"},
    "no-text":     {body: `{"other":true}`, failure: "must export an object"},
    "bare-string": {body: `"bare"`, failure: "must be an object"},
    "empty-text":  {body: `{"text":""}`, failure: "must be a non-empty string"},
  } {
    shared.WriteFile(t, filepath.Join(project, name, "banner.config.json"), scenario.body)
    text, reports, err := resolve(name + "/banner.config.json")
    if want := "input " + name + ", hash, path"; reports != want {
      t.Errorf("%s: reported %q, want %q", name, reports, want)
    }
    if scenario.failure == "" && (err != nil || text != scenario.text) {
      t.Errorf("%s: text=%q err=%v, want %q", name, text, err, scenario.text)
    }
    if scenario.failure != "" && (err == nil || !strings.Contains(err.Error(), scenario.failure)) {
      t.Errorf("%s: text=%q err=%v, want an error with %q", name, text, err, scenario.failure)
    }
  }

  if _, err := shared.BannerResolveBannerText(map[string]any{}, filepath.Join(root, "empty"), ""); err == nil ||
    !strings.Contains(err.Error(), "no banner.config.{ts,cts,mts,js,cjs,mjs,json}") ||
    !strings.Contains(err.Error(), `set "configFile" in the tsconfig plugin entry`) {
    t.Fatalf("empty search: %v", err)
  }
  shared.WriteFile(t, filepath.Join(root, "banner.config.json"), `{"text":"discovered"}`)
  if text, err := shared.BannerResolveBannerText(map[string]any{}, root, tsconfig); err != nil || text != "discovered" {
    t.Fatalf("discovered config: text=%q err=%v", text, err)
  }
  shared.WriteFile(t, filepath.Join(project, "banner.config.json"), `{"text":"one"}`)
  shared.WriteFile(t, filepath.Join(project, "banner.config.cjs"), `module.exports = { text: "two" };`)
  if _, err := shared.BannerResolveBannerText(map[string]any{}, root, tsconfig); err == nil || !strings.Contains(err.Error(), "multiple banner config files") {
    t.Fatalf("ambiguous directory: %v", err)
  }
}
