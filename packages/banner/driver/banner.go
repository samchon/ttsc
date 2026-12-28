package banner

import (
  _ "embed"
  "fmt"
  "path/filepath"
  "slices"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloader"
)

func init() {
  driver.RegisterPlugin(plugin{})
}

// plugin implements driver.SourcePreamblePlugin for @ttsc/banner.
type plugin struct{}

// frameworkKeys lists the tsconfig plugin-entry keys that the ttsc host
// framework owns. They are accepted without error; all other keys are rejected.
var frameworkKeys = map[string]struct{}{
  "enabled":   {},
  "name":      {},
  "stage":     {},
  "transform": {},
}

// validateBannerConfig rejects any tsconfig plugin entry key that is not a
// known framework key and is not the single banner-specific "configFile" key.
func validateBannerConfig(config map[string]any) error {
  for key := range config {
    if _, ok := frameworkKeys[key]; ok {
      continue
    }
    if key == "configFile" {
      continue
    }
    return fmt.Errorf(
      "@ttsc/banner: tsconfig plugin entry contains unsupported key %q. "+
        "Banner options must be placed in a banner.config.{ts,cts,mts,js,cjs,mjs,json} file. "+
        "The only accepted key in the tsconfig entry is \"configFile\" (optional path to the config file).",
      key,
    )
  }
  return nil
}

// configReader is the source of the module that reads the banner text out of
// what an executable config exports.
//
//go:embed config_reader.cjs
var configReader string

// configs evaluates the banner configs of this process. The plugin's hook has no
// owner that outlives one Program, and a value lasts longer.
var configs = &configloader.Loader{Plugin: "banner", Reader: configReader, Checks: map[string]any{"strict": true}}

// SourcePreamble resolves the banner text from the plugin config and returns it
// formatted as JSDoc source for the host to prepend before parsing.
//
// Failure returns no preamble and does not report dependency completeness. It
// does report the config inputs that led to it.
// Successful evaluation reports universal config inputs because the same banner
// text applies to every file. The host invokes this operation once per Program,
// then its filesystem wrapper injects the returned text and applies emit policy.
//
// CRLF normalization, trailing blank-line removal and closing-delimiter escaping
// make consumer text a closed comment. The host owns placement, authored-position
// remapping and removeComments. Discovery probes seven names per ancestor, then
// parsing and formatting process the config/banner bytes linearly.
//
// How a config runs, which tools it takes from the project and when its value is
// reused are rules of configloader.Loader. An observation that the runtime does
// not support is reported apart from a changed input, so a fresh evaluation can
// succeed without claiming inputs that a host may reuse it by.
func (plugin) SourcePreamble(ctx driver.PluginContext) (string, error) {
  preamble, err := parseBanner(ctx.Entry.Config, ctx.Cwd, ctx.Tsconfig, ctx)
  if err != nil {
    return "", err
  }
  // Every file receives the same text, and that text comes from
  // banner.config.* alone — including, for a script or TypeScript config, every
  // module the loader pulled in, each of which was reported above as a host
  // input. Host inputs stay universal under the completeness contract, so a
  // config edit still invalidates every file while an unrelated type edit stops
  // doing so (samchon/ttsc#1263).
  ctx.ReportDependenciesComplete()
  return preamble, nil
}

// parseBanner resolves banner text and formats it as a JSDoc block comment,
// stripping trailing blank lines first, while forwarding exact config
// witnesses.
func parseBanner(config map[string]any, cwd, tsconfigPath string, reporter configloader.Reporter) (string, error) {
  text, err := resolveBannerText(config, cwd, tsconfigPath, reporter)
  if err != nil {
    return "", err
  }
  lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
  for len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) == "" {
    lines = lines[:len(lines)-1]
  }
  var b strings.Builder
  sep := strings.Repeat("-", 64)
  b.WriteString("/**\n")
  b.WriteString(" * ")
  b.WriteString(sep)
  b.WriteByte('\n')
  for _, line := range lines {
    b.WriteString(" * ")
    b.WriteString(sanitizeJSDocLine(line))
    b.WriteByte('\n')
  }
  b.WriteString(" *\n")
  b.WriteString(" * @packageDocumentation\n ")
  b.WriteString("*/\n")
  return b.String(), nil
}

// sanitizeJSDocLine escapes any JSDoc-closing sequence in a banner text line
// by replacing "*/" with "* /" so the generated block comment stays valid.
func sanitizeJSDocLine(line string) string {
  return strings.ReplaceAll(line, "*/", "* /")
}

// resolveBannerText extracts the banner text from the plugin config. The entry
// is validated first: only the "configFile" key (plus framework keys) is
// accepted. When "configFile" is present its value is resolved to an absolute
// path and loaded; when absent the upward-walk discovery is used. Returns an
// error when the config is invalid or no banner text can be found.
//
// The project whose tools run a typed config is the one that the discovery began
// from. Configuration value loading stays separate from observation capability:
// an incomplete observation is reported beside the known witnesses, which it
// neither deletes nor restores, and the evaluated value stays usable.
func resolveBannerText(config map[string]any, cwd, tsconfigPath string, reporter configloader.Reporter) (string, error) {
  if err := validateBannerConfig(config); err != nil {
    return "", err
  }

  var location string
  if rawConfigFile, ok := config["configFile"]; ok {
    configFile, ok := rawConfigFile.(string)
    if !ok || strings.TrimSpace(configFile) == "" {
      return "", fmt.Errorf("@ttsc/banner: \"configFile\" must be a non-empty string path")
    }
    location = resolveBannerConfigPath(configFile, cwd, tsconfigPath)
  } else {
    discovered, probed, err := findBannerConfigFile(cwd, tsconfigPath)
    // Report the rejected candidates before the error checks: a search that ended
    // ambiguous or empty examined them just the same, and a consumer that learns
    // of them can invalidate a generation the next search would answer
    // differently.
    driver.ReportRejectedConfigCandidates(probed, reporter.ReportHostInputHash, reporter.ReportHostInputRealpath)
    if err != nil {
      return "", err
    }
    if discovered == "" {
      return "", fmt.Errorf("@ttsc/banner: no banner.config.{ts,cts,mts,js,cjs,mjs,json} file found; create one or set \"configFile\" in the tsconfig plugin entry")
    }
    location = discovered
  }
  // A failure has inputs too. A watching host waits for one of them to change,
  // so it must hear about the imported file that is to be repaired
  // (samchon/ttsc#2839).
  loaded, err := loadBannerConfig(location, tsconfigBaseDir(cwd, tsconfigPath))
  configloader.Report(loaded, reporter)
  if err != nil {
    return "", err
  }
  text, ok, err := bannerTextFromConfigValue(loaded.Value, filepath.Base(location))
  if err != nil {
    return "", err
  }
  if !ok {
    return "", fmt.Errorf("@ttsc/banner: %s must export an object with a non-empty \"text\" string", location)
  }
  return text, nil
}

// loadBannerConfig returns the value of the config at location, which must have
// one of the names that the discovery looks for, with the inputs of its load.
// bannerTextFromConfigValue validates the value.
func loadBannerConfig(location, root string) (configevaluations.Evaluation, error) {
  if !isBannerConfigFileName(filepath.Base(location)) {
    // The plugin entry alone decides this, and nothing was read.
    return configevaluations.Evaluation{Complete: true}, fmt.Errorf("@ttsc/banner: config file must be named banner.config.{ts,cts,mts,js,cjs,mjs,json}: %s", location)
  }
  return configs.Load(location, root)
}

// isBannerConfigFileName reports whether name is an allowed banner config file name.
func isBannerConfigFileName(name string) bool {
  return slices.Contains(bannerConfigFilenames, name)
}

// bannerTextFromConfigValue extracts a banner text string from a config value.
// A banner config value must be an object with a non-empty "text" string; raw
// may also be nil (not present). Returns (text, true, nil) on success,
// ("", false, nil) when absent, or ("", true, err) on a type mismatch. label is
// used in error messages and is the config file's base name (e.g.
// "banner.config.json").
func bannerTextFromConfigValue(raw any, label string) (string, bool, error) {
  if raw == nil {
    return "", false, nil
  }
  object, ok := raw.(map[string]any)
  if !ok {
    return "", true, fmt.Errorf("@ttsc/banner: %s must be an object with a non-empty \"text\" string", label)
  }
  rawText, ok := object["text"]
  if !ok {
    return "", false, nil
  }
  text, ok := rawText.(string)
  if !ok || strings.TrimSpace(text) == "" {
    return "", true, fmt.Errorf("@ttsc/banner: %s.text must be a non-empty string", label)
  }
  return text, true, nil
}

// bannerConfigFilenames lists supported discovery names. Multiple files in one
// directory are ambiguous; this order does not select a preferred format.
var bannerConfigFilenames = []string{
  "banner.config.json",
  "banner.config.js",
  "banner.config.cjs",
  "banner.config.mjs",
  "banner.config.ts",
  "banner.config.cts",
  "banner.config.mts",
}

// findBannerConfigFile walks up from the tsconfig (or cwd) directory looking for
// a banner.config.{ts,cts,mts,js,cjs,mjs,json} file. Returns the path when exactly
// one match is found per directory, "" when none exists at any level, or an
// error when multiple candidates exist in the same directory.
//
// The second return value is every candidate the walk examined and rejected,
// each carrying whether it was absent or a directory wearing the name. Those
// paths decide the result as much as the file it returned: one
// created nearer the entry wins the next search outright, and one created
// beside the match makes that directory ambiguous. The caller reports them so a
// persistent consumer stops serving output built from a config a cold run would
// no longer choose (samchon/ttsc#1271).
func findBannerConfigFile(cwd, tsconfigPath string) (string, []driver.ConfigCandidate, error) {
  discovery := driver.DiscoverConfigFile(tsconfigBaseDir(cwd, tsconfigPath), bannerConfigFilenames)
  if len(discovery.Matches) > 1 {
    names := make([]string, len(discovery.Matches))
    for i, match := range discovery.Matches {
      names[i] = filepath.Base(match)
    }
    return "", discovery.Probed, fmt.Errorf(
      "@ttsc/banner: multiple banner config files found in %s (%s); set \"configFile\" explicitly in the tsconfig plugin entry",
      discovery.Directory, strings.Join(names, ", "),
    )
  }
  if len(discovery.Matches) == 1 {
    return discovery.Matches[0], discovery.Probed, nil
  }
  return "", discovery.Probed, nil
}

// resolveBannerConfigPath resolves a config path from the plugin entry.
// Absolute paths are returned as-is; relative paths are resolved against the
// tsconfig directory (or cwd when no tsconfig is set).
func resolveBannerConfigPath(configPath, cwd, tsconfigPath string) string {
  if filepath.IsAbs(configPath) {
    return configPath
  }
  return filepath.Join(tsconfigBaseDir(cwd, tsconfigPath), configPath)
}

// tsconfigBaseDir returns the base directory both for resolving an explicit
// `configFile` path and for starting the upward banner-config-file search.
// The launcher's explicit project-root channel (driver.PluginConfigDirEnv)
// wins when set — the tsconfig may be a generated wrapper in a temp directory
// that no longer identifies the project — otherwise the directory containing
// the tsconfig is used, falling back to cwd when tsconfigPath is empty.
func tsconfigBaseDir(cwd, tsconfigPath string) string {
  return driver.PluginConfigBaseDir(cwd, tsconfigPath)
}
