package strip_test

import (
  "path/filepath"
  "reflect"
  "testing"

  shared "github.com/samchon/ttsc/packages/strip/test/internal/shared"
)

// TestConfigAnchorsAtThePluginConfigDir verifies that TTSC_PLUGIN_CONFIG_DIR,
// not the tsconfig's directory, is where a strip configuration is looked for.
//
// Build integrations such as @ttsc/unplugin compile through a generated wrapper
// tsconfig in the system temp directory. Searching from there never reaches the
// project, silently applies the built-in defaults or any strip.config above the
// temp directory, and leaves a relative configFile without its file.
//
// 1. Seed a project with two configs and a wrapper with a config of its own.
// 2. Name the project in the variable and load through the wrapper tsconfig.
// 3. Require the project's calls from discovery and from a relative configFile.
//
// @evidence contracts/testing.md#behavioral-verification With the variable naming the project, loadStripConfigMap returns exactly logger.trace from the discovered strip.config.json and exactly logger.debug from the relative configFile custom.strip.json.
// @evidence contracts/testing.md#independent-expectations Each authored file lists one call no other file lists, so the returned call names the file that was read.
// @evidence contracts/testing.md#distinguishing-cases The wrapper directory holds a decoy under the discovered name and none under the explicit one. An ignored variable therefore returns the decoy's console.info for discovery and a read error for configFile. Discovery without the variable has its own case.
// @evidence contracts/testing.md#execution-ownership The loader, path resolution and JSON parsing run in the Go test process. The wrapper tsconfig is only a path, and no Node or compiler starts.
func TestConfigAnchorsAtThePluginConfigDir(t *testing.T) {
  project := shared.SeedProject(t, map[string]string{
    "strip.config.json": `{"calls":["logger.trace"],"statements":[]}`,
    "custom.strip.json": `{"calls":["logger.debug"],"statements":["debugger"]}`,
  })
  wrapper := shared.SeedProject(t, map[string]string{
    "tsconfig.json":     `{"compilerOptions":{"target":"ES2022"}}`,
    "strip.config.json": `{"calls":["console.info"],"statements":[]}`,
  })
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", project)
  for want, entry := range map[string]map[string]any{
    "logger.trace": {"transform": "@ttsc/strip"},
    "logger.debug": {"transform": "@ttsc/strip", "configFile": "custom.strip.json"},
  } {
    config, err := stripLoadStripConfigMap(entry, project, filepath.Join(wrapper, "tsconfig.json"))
    if err != nil {
      t.Errorf("%v: %v", entry, err)
    } else if !reflect.DeepEqual(config["calls"], []any{want}) {
      t.Errorf("%v: calls = %#v, want only %s", entry, config["calls"], want)
    }
  }
}
