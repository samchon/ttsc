package strip

import (
  _ "embed"
  "fmt"
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloader"
)

// stripConfigFilenames is the ordered list of candidate filenames that
// findStripConfigFile checks in each directory during upward discovery.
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
var allowedTsconfigKeys = map[string]struct{}{
  "configFile": {},
  "enabled":    {},
  "name":       {},
  "stage":      {},
  "transform":  {},
}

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
  for key := range pluginConfig {
    if _, ok := allowedTsconfigKeys[key]; !ok {
      return nil, fmt.Errorf(
        "@ttsc/strip: tsconfig plugin entry contains unsupported key %q; "+
          "strip configuration must be supplied via a strip.config.* file "+
          "(use the \"configFile\" key to point at a custom path)",
        key,
      )
    }
  }

  // Resolve the config file: explicit configFile wins over discovery.
  configFilePath := ""
  if rawCF, ok := pluginConfig["configFile"]; ok {
    cf, ok := rawCF.(string)
    if !ok || strings.TrimSpace(cf) == "" {
      return nil, fmt.Errorf("@ttsc/strip: \"configFile\" must be a non-empty string path")
    }
    configFilePath = resolveStripConfigFilePath(cf, cwd, tsconfigPath)
  } else {
    discovered, probed, err := findStripConfigFile(cwd, tsconfigPath)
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
  loaded, err := configs.Load(configFilePath, stripDiscoveryBaseDir(cwd, tsconfigPath))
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

// findStripConfigFile walks upward from the tsconfig directory (or cwd when no
// tsconfig is set) and returns the first directory that contains exactly one
// strip.config.* file. Multiple candidates in the same directory is an error.
// Returns "" (no error) when the filesystem root is reached without a match.
//
// The second return value is every candidate the walk examined and rejected,
// each carrying whether it was absent or a directory wearing the name. Those
// decide the result as much as the file it returned: one created
// nearer the entry wins the next search, and one created beside the match makes
// that directory ambiguous. Without them a persistent consumer keeps applying
// the rules of a config a cold run would no longer choose — or keeps stripping
// under the built-in defaults after a real config appeared
// (samchon/ttsc#1271).
func findStripConfigFile(cwd, tsconfigPath string) (string, []driver.ConfigCandidate, error) {
  discovery := driver.DiscoverConfigFile(stripDiscoveryBaseDir(cwd, tsconfigPath), stripConfigFilenames)
  if len(discovery.Matches) > 1 {
    names := make([]string, 0, len(discovery.Matches))
    for _, match := range discovery.Matches {
      names = append(names, filepath.Base(match))
    }
    return "", discovery.Probed, fmt.Errorf(
      "@ttsc/strip: multiple strip config files found in %s (%s); "+
        "set \"configFile\" explicitly in the tsconfig plugin entry",
      discovery.Directory, strings.Join(names, ", "),
    )
  }
  if len(discovery.Matches) == 1 {
    return discovery.Matches[0], discovery.Probed, nil
  }
  return "", discovery.Probed, nil
}

// stripDiscoveryBaseDir returns the directory from which auto-discovery walks
// upward. The launcher's explicit project-root channel
// (driver.PluginConfigDirEnv) wins when set — the tsconfig may be a generated
// wrapper in a temp directory that no longer identifies the project —
// otherwise the tsconfig directory is preferred over cwd so nested package
// configs are found relative to the tsconfig that triggered the strip run.
func stripDiscoveryBaseDir(cwd, tsconfigPath string) string {
  return driver.PluginConfigBaseDir(cwd, tsconfigPath)
}

// resolveStripConfigFilePath resolves a user-supplied config path to an
// absolute path. Absolute paths are returned unchanged; relative paths are
// joined to the explicit host discovery anchor, otherwise the tsconfig
// directory (or cwd when no tsconfig is set).
func resolveStripConfigFilePath(configPath, cwd, tsconfigPath string) string {
  if filepath.IsAbs(configPath) {
    return configPath
  }
  return filepath.Join(stripDiscoveryBaseDir(cwd, tsconfigPath), configPath)
}
