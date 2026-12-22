package banner_test

import (
  "crypto/sha256"
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestScriptConfigLoader verifies how a JavaScript banner.config becomes a
// value, which files it depends on and what a failing evaluation reports.
//
// Real Node evaluates one config per decision of the loader script. Each names
// the text it must yield, and competing texts show a wrong selection. Two fake
// Node binaries fix the process outcomes a script cannot choose. The remaining
// payloads are given to the decoder itself, which needs no process.
//
//  1. Evaluate a function below a transpiled default, a default export beside a named text, and a banner object with a nested default.
//  2. Require the inputs of the last one: the config and its helper with their content hashes, and no name Node does not probe.
//  3. Reject an export without text with the loader's own reason.
//  4. Reject unreadable output and a failing process, then every payload without its observations.
//
// @evidence contracts/testing.md#behavioral-verification The config-file dispatcher runs the real loader script in Node for .cjs, .mjs and .js files and returns their texts. The recorded inputs hold the config and its helper with their SHA-256 hashes, and no .tsx candidate. A bad export reports the script's reason, malformed output a parse error, and a process that ends with status 7 its status without the child's stderr. The decoder refuses each payload that lacks a value or an observation.
// @evidence contracts/testing.md#independent-expectations Authored texts, fixed fake output and status 7 define the results. Hashes are computed from the authored bytes. Node's CommonJS resolver tries the bare name and then the extensions it has registered, and .tsx is none of them.
// @evidence contracts/testing.md#distinguishing-cases One config needs both the default unwrapping and the call, one has a losing named export, and one has a losing nested default. TTSC_TSGO_BINARY and TTSC_TTSX_BINARY name absent files, so a script routed through the TypeScript branch fails. Payload rows differ from the accepted one in a single member.
// @evidence contracts/testing.md#execution-ownership The owning loader starts four Node processes on authored configs and two direct launchers for the process protocol. No ttsx, compiler or native sidecar runs.
func TestScriptConfigLoader(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  root := shared.BannerRealpathIfPossible(t.TempDir())
  t.Setenv("TTSC_TSGO_BINARY", filepath.Join(root, "absent", "tsc"))
  t.Setenv("TTSC_TTSX_BINARY", filepath.Join(root, "absent", "ttsx.js"))
  write := func(name, body string) string {
    t.Helper()
    file := filepath.Join(root, filepath.FromSlash(name))
    shared.WriteFile(t, file, body)
    return file
  }

  for file, want := range map[string]string{
    write("called/banner.config.cjs", `module.exports = { default: async () => ({ text: "called" }) };`):             "called",
    write("default/banner.config.mjs", `export const text = "named"; export default { text: "default" };`): "default",
  } {
    raw, err := shared.BannerLoadBannerConfigFile(file, root)
    if err != nil {
      t.Fatal(err)
    }
    if object, ok := raw.(map[string]any); !ok || object["text"] != want {
      t.Errorf("%s: value = %#v, want the text %q", file, raw, want)
    }
  }

  authored := map[string]string{
    "banner.config.js": `module.exports = { text: require("./helper").text, default: { text: "inner" } };`,
    "helper.js":        `exports.text = "outer";`,
  }
  for name, body := range authored {
    write("outer/"+name, body)
  }
  hashes := map[string]string{}
  text, err := shared.BannerResolveBannerTextWithReporters(
    map[string]any{"configFile": filepath.Join(root, "outer", "banner.config.js")}, root, "",
    func(file string) {
      if filepath.Ext(file) == ".tsx" {
        t.Errorf("%s is an input, but Node never probes it", file)
      }
    },
    func(file string, hash *string) {
      if hash != nil {
        hashes[filepath.Base(file)] = *hash
      }
    },
    func(string, *string) {},
  )
  if err != nil || text != "outer" {
    t.Fatalf("banner object with a nested default: text=%q err=%v", text, err)
  }
  for name, body := range authored {
    if want := fmt.Sprintf("%x", sha256.Sum256([]byte(body))); hashes[name] != want {
      t.Errorf("input %s has the hash %q, want %q in %v", name, hashes[name], want, hashes)
    }
  }

  bad := write("bad/banner.config.cjs", `module.exports = { other: true };`)
  if _, err := shared.BannerLoadBannerConfigFile(bad, root); err == nil ||
    !strings.Contains(err.Error(), "load config file") ||
    !strings.Contains(err.Error(), `config file must export an object with a non-empty "text" string`) {
    t.Fatalf("an export without text: %v", err)
  }

  t.Setenv("TTSC_NODE_BINARY", writeDirectLauncher(t, filepath.Join(root, "fake-node-invalid-json"), "not-json", "", 0))
  if _, err := shared.BannerLoadBannerConfigFile(bad, root); err == nil || !strings.Contains(err.Error(), "parse config file") {
    t.Fatalf("malformed output: %v", err)
  }
  // A loader that writes to stderr sends that text straight to this process's
  // stderr as it runs, so it is never collected and cannot be repeated in the
  // error. What the error owes the caller is which config failed and how the
  // process ended.
  t.Setenv("TTSC_NODE_BINARY", writeDirectLauncher(t, filepath.Join(root, "fake-node-stderr"), "", "loader failed", 7))
  if _, err := shared.BannerLoadBannerConfigFile(bad, root); err == nil ||
    !strings.Contains(err.Error(), "load config file") ||
    !strings.Contains(err.Error(), "exit status 7") ||
    strings.Contains(err.Error(), "loader failed") {
    t.Fatalf("a failing process: %v", err)
  }

  // A value without the dependency observations is refused: accepting it would
  // claim complete observations that were never returned.
  const observations = "dependency observations"
  for payload, failure := range map[string]string{
    `{"complete":true,"inputs":[],"hashes":{},"realpaths":{},"value":{"text":"x"}}`: "",
    `{"complete":true,"inputs":[],"hashes":{},"realpaths":{}}`:                      observations,
    `{"inputs":[],"hashes":{},"realpaths":{},"value":{"text":"x"}}`:                 observations,
    `{"complete":true,"hashes":{},"realpaths":{},"value":{"text":"x"}}`:             observations,
    `{"complete":true,"inputs":[],"realpaths":{},"value":{"text":"x"}}`:             observations,
    `{"complete":true,"inputs":[],"hashes":{},"value":{"text":"x"}}`:                observations,
    `{"value":{"text":"x"}}`:                                                        observations,
    `{"__ttscLoaderError":"custom reason"}`:                                         "custom reason",
  } {
    raw, err := shared.BannerDecodeConfigLoaderOutput([]byte(payload))
    if failure == "" {
      if object, ok := raw.(map[string]any); err != nil || !ok || object["text"] != "x" {
        t.Errorf("%s: value=%#v err=%v", payload, raw, err)
      }
    } else if err == nil || !strings.Contains(err.Error(), failure) {
      t.Errorf("%s: err=%v, want %q", payload, err, failure)
    }
  }
}
