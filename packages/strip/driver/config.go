package strip

import (
  _ "embed"
  "fmt"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloader"
)

// stripConfigFilenames is the ordered list of candidate filenames that upward
// discovery checks in each directory.
var stripConfigFilenames = []string{
  "strip.config.ts",
  "strip.config.mts",
  "strip.config.cts",
  "strip.config.js",
  "strip.config.mjs",
  "strip.config.cjs",
  "strip.config.json",
}

// allowedTsconfigKeys lists the tsconfig plugin-entry keys that @ttsc/strip
// accepts. Any other key is a hard error.
var allowedTsconfigKeys = []string{
  "configFile",
  "enabled",
  "name",
  "stage",
  "transform",
}

const unsupportedKeyGuidance = `strip configuration must be supplied via a strip.config.* file (use the "configFile" key to point at a custom path)`

// configReader is the source of the module that reads the strip configuration
// out of what an executable config exports.
//
//go:embed config_reader.cjs
var configReader string

// configs evaluates the strip configs of this process. The plugin's hooks have
// no owner that outlives one Program, and a value lasts longer.
var configs = &configloader.Loader{Plugin: "strip", Reader: configReader, Checks: configloader.LenientChecks()}

// loadStripConfigMap validates the tsconfig plugin entry and loads the strip
// configuration from either an explicit configFile or an auto-discovered
// strip.config.* file. It returns the raw config map ready for parseStrip,
// which applies the built-in defaults to an empty one.
//
// The reporter receives the exact known configuration inputs: the evaluated
// config and everything its evaluation read, and the discovery candidates that
// were rejected on the way. An incomplete observation is reported separately
// from a moved input's missing proof; the evaluated value remains usable.
func loadStripConfigMap(pluginConfig map[string]any, cwd, tsconfigPath string, reporter configloader.Reporter) (map[string]any, error) {
  // Reject any key that @ttsc/strip does not recognise. This surfaces
  // stale inline keys (calls, statements) with a clear error so users
  // migrate to a config file instead of silently using defaults.
  if err := driver.ValidatePluginEntryKeys("@ttsc/strip", pluginConfig, allowedTsconfigKeys, unsupportedKeyGuidance); err != nil {
    return nil, err
  }

  // Resolve the config file: explicit configFile wins over discovery.
  configFilePath := ""
  if rawCF, ok := pluginConfig["configFile"]; ok {
    cf, ok := rawCF.(string)
    if !ok || strings.TrimSpace(cf) == "" {
      return nil, fmt.Errorf("@ttsc/strip: \"configFile\" must be a non-empty string path")
    }
    configFilePath = driver.ResolvePluginConfigPath(cf, cwd, tsconfigPath)
  } else {
    discovered, probed, err := driver.DiscoverSingleConfigFile(
      "@ttsc/strip",
      "strip",
      driver.PluginConfigBaseDir(cwd, tsconfigPath),
      stripConfigFilenames,
    )
    // Report the rejected candidates before the error check and before the
    // defaults path below: a search that ended empty examined them just the
    // same, and falling back to the built-in defaults is exactly the state a
    // config appearing later would change.
    driver.ReportRejectedConfigCandidates(probed, reporter.ReportHostInputHash, reporter.ReportHostInputRealpath)
    if err != nil {
      return nil, err
    }
    configFilePath = discovered
  }

  // No config file found → use defaults (parseStrip treats an empty map
  // as "apply built-in defaults").
  if configFilePath == "" {
    return map[string]any{}, nil
  }

  // The project whose tools run a typed config is the one that the search began
  // from. A failure has inputs too. A host keeps a failed answer until one of
  // them changes, so it must hear about the imported file that is to be repaired
  // (samchon/ttsc#2803).
  loaded, err := configs.Load(configFilePath, driver.PluginConfigBaseDir(cwd, tsconfigPath))
  configloader.Report(loaded, reporter)
  if err != nil {
    return nil, err
  }
  cfg, ok := loaded.Value.(map[string]any)
  if !ok {
    return nil, fmt.Errorf("@ttsc/strip: config file %s must export an object", configFilePath)
  }
  return cfg, nil
}
