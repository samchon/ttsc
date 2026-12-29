package linthost

import (
  "encoding/json"
  "fmt"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "sort"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// ParseRules projects a decoded rule object to a severity map, preserving
// supplied key spelling and rejecting duplicate canonical aliases.
//
// Nil means no rules. Entries accept "off", "warn"/"warning", "error" or
// JSON-decoded float64 values 0, 1, 2, either bare or in a severity/options tuple.
// Unsupported severities, empty tuples and unencodable options return an error.
//
// Tuples are checked and option payloads encoded by the shared parser, then
// discarded from this severity-only result; use ParseRulesWithOptions to retain them.
//
// @evidence contracts/common.md#principled-implementation Delegating to the tuple-aware parser preserves severity validation while intentionally discarding option storage for this severity-only API.
// @evidence contracts/common.md#clear-and-simple-design One parser owns entry decoding; this wrapper only projects the severity result.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid severity is returned as an error rather than silently disabled to satisfy a consumer.
// @evidence contracts/common.md#meaningful-documentation Native prose describes decoded input, nil, complete severity vocabulary, tuple errors, key spelling and the option-bearing alternative before separate tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ParseRules performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms The shared parser sorts n stored names, scans entries and encodes supplied option bytes, O(n log n) name comparisons plus name and payload bytes. Delegation preserves the same strict tuple/error semantics; only the severity map is transferred, while temporary option maps and bytes become reclaimable after return.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This decoded-value projection owns no shared producer or cross-call identity for mutable caller inputs.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the new severity map; temporary discarded option storage is not retained by this wrapper. No handle or task is acquired.
func ParseRules(raw any) (RuleConfig, error) {
  cfg, _, err := ParseRulesWithOptions(raw)
  return cfg, err
}

// ParseRulesWithOptions accepts either a severity literal or a
// `[severity, ...options]` tuple per rule and returns the severity map
// alongside an options map keyed by rule name. The options map only
// contains entries for rules whose configuration carries option slots.
// Keys retain their supplied spelling. Distinct keys for one canonical rule are
// rejected, including duplicate aliases with equal severities or payloads.
// JSON-loaded option slots retain nested object-entry order; an ordinary Go map
// has no authored member order for this boundary to recover.
//
// @evidence contracts/common.md#principled-implementation Canonical identity validation rejects ambiguous maps before entry decoding separates severity and JSON option slots, preserving each tuple and one-slot shape.
// @evidence contracts/common.md#clear-and-simple-design The boundary validates a raw object once and returns paired maps for existing severity and option consumers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Ambiguous aliases are errors regardless of equal values, rather than iteration-order precedence; invalid entries do not receive fabricated defaults.
// @evidence contracts/common.md#meaningful-documentation Native prose explains tuple shape, option-map population and preserved key spelling with a blank line before tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ParseRulesWithOptions decodes an already-loaded rules value and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms Canonical-name validation sorts n rule names before a linear entry pass, requiring O(n log n) name comparisons plus hashing/name-byte work. Option encoding examines the supplied payload bytes and allocates the returned JSON; result maps scale with rule and option counts.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ParseRulesWithOptions keeps no cache; every call decodes its argument.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned maps are new and owned by the caller; no handle or task is acquired.
func ParseRulesWithOptions(raw any) (RuleConfig, RuleOptionsMap, error) {
  if raw == nil {
    return RuleConfig{}, RuleOptionsMap{}, nil
  }
  dict, ok := raw.(map[string]any)
  if !ok {
    return nil, nil, fmt.Errorf("@ttsc/lint: \"rules\" must be an object, got %T", raw)
  }
  if err := validateCanonicalRuleNames(dict); err != nil {
    return nil, nil, err
  }
  return parseRuleMap(dict, false)
}

// parseRuleMap parses a raw rule-severity/options dictionary in deterministic
// key order. When normalize is true, each key is stored under its canonical
// built-in name (used for external config files after collision checks).
func parseRuleMap(entries map[string]any, normalize bool) (RuleConfig, RuleOptionsMap, error) {
  cfg := make(RuleConfig, len(entries))
  opts := make(RuleOptionsMap)
  for _, name := range slices.Sorted(maps.Keys(entries)) {
    sev, raw, err := parseRuleEntry(entries[name])
    if err != nil {
      return nil, nil, fmt.Errorf("@ttsc/lint: rule %q: %w", name, err)
    }
    key := name
    if normalize {
      key = normalizeBuiltinRuleName(name)
    }
    cfg[key] = sev
    if len(raw) > 0 {
      opts[key] = raw
    }
  }
  return cfg, opts, nil
}

// parseRuleEntry splits a rule entry into its severity and optional positional
// options. A single option keeps its JSON shape for existing object-option
// rules. Two or more options become a JSON array so canonical ESLint rules
// with several positional slots can decode them without parser special cases.
func parseRuleEntry(value any) (Severity, json.RawMessage, error) {
  if tuple, ok := value.([]any); ok {
    if len(tuple) == 0 {
      return SeverityOff, nil, fmt.Errorf("severity tuple must not be empty")
    }
    sev, err := parseSeverity(tuple[0])
    if err != nil {
      return SeverityOff, nil, err
    }
    if len(tuple) == 1 {
      return sev, nil, nil
    }
    if len(tuple) == 2 && tuple[1] == nil {
      return sev, nil, nil
    }
    var payload any = tuple[1]
    if len(tuple) > 2 {
      payload = tuple[1:]
    }
    encoded, err := json.Marshal(payload)
    if err != nil {
      return SeverityOff, nil, fmt.Errorf("encode options: %w", err)
    }
    return sev, encoded, nil
  }
  sev, err := parseSeverity(value)
  return sev, nil, err
}

// parseExternalConfigStore parses a single `ITtscLintConfig` object into a
// *ConfigStore. `configDir` anchors glob resolution and `extends` lookups; it
// is empty for in-memory inputs that do not load from a real file.
func parseExternalConfigStore(raw any, configDir string) (*ConfigStore, error) {
  return collectConfigStore(raw, configDir, "")
}

// collectConfigStore parses a single `ITtscLintConfig` object into a fresh
// *ConfigStore. `rootPath` is the absolute path of the file `raw` was loaded
// from, or "" for in-memory inputs; when set it seeds the `extends` cycle
// guard so a config that `extends` itself (directly or transitively) is
// rejected.
func collectConfigStore(raw any, configDir, rootPath string) (*ConfigStore, error) {
  store, err := collectConfigStoreWithin(raw, configDir, rootPath, configDir, nil)
  if err != nil {
    return nil, err
  }
  return store, nil
}

// On failure the loader still needs the paths collected before the error.
func collectConfigStoreWithin(
  raw any,
  configDir string,
  rootPath string,
  resolutionRoot string,
  proofs *configProofs,
) (*ConfigStore, error) {
  store := &ConfigStore{
    patterns:       &userPatternCache{},
    folded:         newBoundedMap[configFoldKey, foldedRuleConfig](configFoldCacheLimit),
    resolutionRoot: filepath.Clean(resolutionRoot),
  }
  var chain []string
  if rootPath != "" {
    rootPath = filepath.Clean(rootPath)
    chain = []string{rootPath}
    store.paths = append(store.paths, rootPath)
  }
  err := collectConfigObject(store, raw, configDir, "config", chain, proofs)
  return store, err
}

// extendsDepthLimit caps how many `extends` hops collectConfigObject will
// follow. The cycle check in appendExtendsLink already rejects every loop;
// this is a backstop so a config chain that escapes that check (e.g. a future
// change that resolves the same file under two different cleaned paths) still
// fails fast instead of spawning an unbounded run of `ttsx`/`node`
// config-loader subprocesses — one per hop.
const extendsDepthLimit = 32

// appendExtendsLink validates that following the `extends` target at `next`
// neither closes a cycle nor exceeds extendsDepthLimit, then returns `chain`
// extended by `next`. `chain` holds the resolved absolute paths of every
// config file already on the current `extends` lineage, root first. The guard
// runs before a file is loaded so a cyclic chain fails fast instead of
// re-reading files (and re-spawning subprocesses) without bound.
func appendExtendsLink(chain []string, next string) ([]string, error) {
  for i, prior := range chain {
    if prior == next {
      // chain[i:] capped at its own length so append allocates a fresh
      // backing array rather than mutating the caller's `chain`.
      cycle := append(chain[i:len(chain):len(chain)], next)
      return nil, fmt.Errorf(
        "@ttsc/lint: extends cycle detected: %s",
        strings.Join(cycle, " -> "),
      )
    }
  }
  if len(chain) >= extendsDepthLimit {
    return nil, fmt.Errorf(
      "@ttsc/lint: extends chain exceeds the depth limit of %d: %s -> ...",
      extendsDepthLimit,
      strings.Join(chain, " -> "),
    )
  }
  extended := make([]string, len(chain)+1)
  copy(extended, chain)
  extended[len(chain)] = next
  return extended, nil
}

// collectConfigObject parses one `ITtscLintConfig` object into `store`,
// appending one ConfigEntry for the object's own rules (and, recursively, the
// entries of any `extends`-named config file). The extends-target's entries
// are appended first so the extending file's local rules win on collision.
//
// `chain` carries the resolved absolute paths of the config files already on
// the current `extends` lineage (root first); appendExtendsLink consults it to
// reject cyclic or pathologically deep chains before another file is read.
func collectConfigObject(store *ConfigStore, raw any, baseDir, path string, chain []string, proofs *configProofs) error {
  obj, ok := raw.(map[string]any)
  if !ok {
    return fmt.Errorf("@ttsc/lint: %s must be an ITtscLintConfig object, got %T", path, raw)
  }
  if err := rejectUnknownConfigKeys(obj, path); err != nil {
    return err
  }

  if extended, hasExtends := obj["extends"]; hasExtends && extended != nil {
    extendsStr, ok := extended.(string)
    if !ok {
      return fmt.Errorf("@ttsc/lint: %s.extends must be a string path to another config file, got %T", path, extended)
    }
    if strings.TrimSpace(extendsStr) == "" {
      return fmt.Errorf("@ttsc/lint: %s.extends must not be empty", path)
    }
    location := extendsStr
    if !filepath.IsAbs(location) {
      location = filepath.Join(baseDir, location)
    }
    location = filepath.Clean(location)
    extendedChain, err := appendExtendsLink(chain, location)
    if err != nil {
      return err
    }
    if !containsPath(store.paths, location) {
      store.paths = append(store.paths, location)
    }
    evaluated, err := loadConfigFileEvaluationWithin(
      location,
      store.resolutionRoot,
      proofs,
    )
    appendConfigEvaluation(store, location, evaluated)
    if err != nil {
      return err
    }
    if err := collectConfigObject(store, evaluated.value, filepath.Dir(location), path+".extends", extendedChain, proofs); err != nil {
      return err
    }
  }

  if pluginsMap, ok := obj["plugins"].(map[string]any); ok {
    for namespace, rawPlugin := range pluginsMap {
      if namespace == "" {
        continue
      }
      if store.pluginNamespaces == nil {
        store.pluginNamespaces = make(map[string]struct{})
      }
      store.pluginNamespaces[namespace] = struct{}{}
      if pluginObj, ok := rawPlugin.(map[string]any); ok {
        if rulesList, ok := pluginObj["rules"].([]any); ok {
          for _, item := range rulesList {
            if ruleName, ok := item.(string); ok && ruleName != "" {
              if store.pluginRules == nil {
                store.pluginRules = make(map[string]struct{})
              }
              store.pluginRules[ruleName] = struct{}{}
              store.pluginRules[namespace+"/"+ruleName] = struct{}{}
            }
          }
        }
      }
    }
  }

  _, hasFilesSelector := obj["files"]
  files, err := parsePatternList(obj["files"], path+".files")
  if err != nil {
    return err
  }
  ignores, err := parsePatternList(obj["ignores"], path+".ignores")
  if err != nil {
    return err
  }

  // An `ignores` list without a `files` filter is a GLOBAL ignore: a config
  // file is a single ITtscLintConfig object, so its top-level `ignores` is
  // the only way an author can say "never lint these files". It must
  // therefore exclude the matched files from every entry of the resolved
  // chain — including entries folded in via `extends`, which otherwise
  // carry no ignores of their own and would keep linting the excluded
  // files (samchon/ttsc: `extends` + `ignores` + `rules` leaked the base
  // config's rules onto ignored paths). When `files` IS present the
  // ignores only refine that entry's selection, matching ESLint's
  // entry-scoped semantics, and no global entry is added.
  if len(files) == 0 && len(ignores) > 0 {
    store.entries = append(store.entries, ConfigEntry{
      BaseDir:    baseDir,
      Ignores:    ignores,
      IgnoreOnly: true,
    })
  }

  rulesValue, hasRules := obj["rules"]
  formatValue, hasFormat := obj["format"]
  if hasRules || hasFormat {
    // Expand the format block (if any) into a rules-shaped map, then
    // overlay the user's explicit `rules` entries. Formatter settings live
    // exclusively in the `format` block: any `format/*` key in `rules` is
    // dropped below (never activates, never overrides the format block), so
    // the overlay only ever layers lint-rule severities on top.
    var formatRulesRaw map[string]any
    if hasFormat {
      formatMap, ok := formatValue.(map[string]any)
      if !ok {
        return fmt.Errorf("@ttsc/lint: %s.format must be an object, got %T", path, formatValue)
      }
      expanded, err := expandFormatBlock(formatMap)
      if err != nil {
        return err
      }
      formatRulesRaw = expanded
    }
    var rulesMap map[string]any
    if hasRules {
      typedMap, ok := rulesValue.(map[string]any)
      if !ok {
        return fmt.Errorf("@ttsc/lint: %s.rules must be a rule severity map, got %T", path, rulesValue)
      }
      if err := validateCanonicalRuleNames(typedMap); err != nil {
        return fmt.Errorf("%s.rules: %w", path, err)
      }
      // `format/*` rules are configured exclusively through the `format`
      // block; they are never valid keys in `rules`. One that appears is
      // dropped silently and has no effect rather than erroring.
      // Evaluated objects can be shared by concurrent cache readers. Filter
      // into owned storage instead of deleting from the cached source map.
      rulesMap = make(map[string]any, len(typedMap))
      for key, value := range typedMap {
        if !isFormatRuleName(normalizeBuiltinRuleName(key)) {
          rulesMap[key] = value
        }
      }
    }
    merged := mergeRuleMaps(formatRulesRaw, rulesMap)
    if len(merged) > 0 {
      parsed, entryOptions, err := parseExternalRuleMapInto(merged)
      if err != nil {
        return err
      }
      store.entries = append(store.entries, ConfigEntry{
        BaseDir:          baseDir,
        Files:            files,
        HasFilesSelector: hasFilesSelector,
        Ignores:          ignores,
        Rules:            parsed,
        Options:          entryOptions,
      })
    }
  }
  return nil
}

// parseExternalRuleMapInto parses one entry's rules and option tuples. Options
// stay on the ConfigEntry that owns their files/ignores scope; no project-wide
// mirror is created. The caller has rejected two spellings of one rule.
func parseExternalRuleMapInto(entries map[string]any) (RuleConfig, RuleOptionsMap, error) {
  return parseRuleMap(entries, true)
}

// rejectUnknownConfigKeys surfaces typos in top-level config-file keys at the
// boundary rather than silently ignoring them. The key set mirrors
// `ITtscLintConfig` exactly.
func rejectUnknownConfigKeys(value map[string]any, path string) error {
  for _, key := range slices.Sorted(maps.Keys(value)) {
    switch key {
    case "files", "ignores", "extends", "plugins", "rules", "format":
      continue
    default:
      return fmt.Errorf("@ttsc/lint: %s has unknown key %q; a lint config file must be an ITtscLintConfig object (files, ignores, extends, plugins, rules, format)", path, key)
    }
  }
  return nil
}

// parsePatternList coerces a raw config value to a string slice for use as a
// `files` or `ignores` pattern list. Accepts a bare string (single-pattern
// shorthand) or a string array. Empty patterns are rejected eagerly.
func parsePatternList(raw any, path string) ([]string, error) {
  if raw == nil {
    return nil, nil
  }
  switch typed := raw.(type) {
  case string:
    if strings.TrimSpace(typed) == "" {
      return nil, fmt.Errorf("@ttsc/lint: %s must not contain an empty pattern", path)
    }
    return []string{typed}, nil
  case []any:
    out := make([]string, 0, len(typed))
    for i, item := range typed {
      pattern, ok := item.(string)
      if !ok {
        return nil, fmt.Errorf("@ttsc/lint: %s[%d] must be a string, got %T", path, i, item)
      }
      if strings.TrimSpace(pattern) == "" {
        return nil, fmt.Errorf("@ttsc/lint: %s[%d] must not be empty", path, i)
      }
      out = append(out, pattern)
    }
    return out, nil
  default:
    return nil, fmt.Errorf("@ttsc/lint: %s must be a string or string array, got %T", path, raw)
  }
}

// LoadRuleConfig resolves the lint config for one plugin entry and flattens it
// to a plain RuleConfig (no glob scoping). Metadata consumers can use the
// unconstrained severity union; file execution should use LoadConfigResolver.
//
// @evidence contracts/common.md#principled-implementation The loader delegates config evaluation and projects the resolver's supported severity view, preserving store off declarations through Flatten.
// @evidence contracts/common.md#clear-and-simple-design One adapter owns the legacy severity-only return shape while the scoped loader owns discovery and parsing.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Resolver type handling corresponds to real supported representations and does not bypass per-file execution policy.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies metadata use and directs file execution to the scoped resolver, with separated tags.
// @evidence contracts/portability.md#os-neutral-implementation LoadRuleConfig carries native cwd/tsconfig/config paths through LoadConfigResolver. That boundary uses filepath-based project anchoring and native discovery/evaluation helpers, while file URLs and executable argument forms belong to their loader owners; this projection introduces no case-folding or shell command text.
// @evidence contracts/performance.md#efficient-algorithms LoadRuleConfig includes the delegated discovery, config-byte parsing/evaluation, dependency validation and store construction costs of LoadConfigResolver. Store projection adds Flatten entry/rule/name work and a fresh severity map; alternate resolver representations supply their own severity view. A fixed type switch does not make the owning load constant-cost.
// @evidence contracts/performance.md#reuse-equivalent-work Executable config evaluation reuses the dependency-validated memory/disk producer reached through LoadConfigResolver; this adapter adds no projection cache. The ConfigStore branch returns fresh writable severity membership, so evaluation reuse does not imply sharing caller-mutable projection maps.
// @evidence contracts/performance.md#bound-retention-and-release-resources The delegated loader owns temporary files and synchronous evaluator children; its shared evaluation cache outlives this adapter. The returned severity map belongs to the caller: ConfigStore produces new membership while a RuleConfig resolver is returned directly. Temporary parsed store metadata becomes reclaimable when otherwise unreferenced; this function imposes no cache eviction or result-size bound.
func LoadRuleConfig(entry *PluginEntry, cwd, tsconfigPath string) (RuleConfig, error) {
  resolver, err := LoadConfigResolver(entry, cwd, tsconfigPath)
  if err != nil {
    return nil, err
  }
  if store, ok := resolver.(*ConfigStore); ok {
    return store.Flatten(), nil
  }
  return resolver.EnabledRuleConfig(), nil
}

// LoadConfigResolver resolves one plugin entry into the engine-facing config
// model.
//
// The tsconfig plugin entry carries exactly one optional lint-specific key:
// `configFile`, a path (relative to the tsconfig directory, or absolute) to
// the lint config file. When `configFile` is set, that file is loaded; when it
// is absent, a `lint.config.*` / `ttsc-lint.config.*` file is discovered by
// walking upward from the tsconfig directory and then from the working
// directory (see discoveryConfigBaseDirsForProject for the embedder-declared origin).
//
// All rules, format options, and contributor plugins live in the config file
// itself; the tsconfig entry has no inline rule/format/plugin surface.
//
// Executable configs are cached against their recorded module dependencies and
// the environment variables they asked for, not arbitrary network or
// user-performed filesystem reads. Set TTSC_LINT_DISABLE_CONFIG_CACHE for
// configs that depend on such inputs.
// Extends chains are bounded to 32 files; dependency tracking is not a sandbox.
//
// @evidence contracts/common.md#principled-implementation Explicit or discovered config paths use the project-root channel and extension-specific evaluator; base-first entry collection preserves inheritance and file scope under the documented dependency and depth limits.
// @evidence contracts/common.md#clear-and-simple-design The public boundary validates configFile and delegates discovery, evaluation and entry folding to their owners rather than supporting parallel inline policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Node's supported hooks track module resolution without replacing foreign fs methods; the bounded extends guard is a documented limit, while cache use for untracked external inputs must be disabled.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain project anchoring, config ownership, cache premises and limits, with a blank comment line before tags.
// @evidence contracts/portability.md#os-neutral-implementation LoadConfigResolver owns native config discovery/loading through its helpers. The launcher project-root channel wins over wrapper tsconfig origins; filepath preserves native path spelling and discovery probes actual candidates without assuming case policy from OS names. JSON uses native reads, JS uses explicit Node arguments/stdin, and TS uses loader-owned file URLs, argument vectors and platform temp/module-link boundaries rather than shell interpolation.
// @evidence contracts/performance.md#efficient-algorithms Discovery probes fourteen names per visited ancestor directory across the selected origins. Loading includes config bytes, executable evaluator work when needed, dependency digest validation, recursive extends and parsed entries/rules/options; each extends lineage is capped at thirty-two files, not total branch population. Provenance helpers perform membership scans and sorting of stored paths/directories, so additional work can be quadratic in their population plus comparison/path bytes. Returned store and temporary evaluation space scale with these inputs; no fixed total time or unmeasured speedup is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work Executable evaluation delegates to a memory/disk cache keyed by version and absolute entry path/content, plus the resolution root for a script config, with recorded dependency fingerprints revalidated on hits and the digest of the variables the config asked for compared on disk hits. Failed evaluations are not stored; dependency changes cause new work. JSON is read directly, and entry folding is performed for each load. Network and arbitrary user filesystem effects are outside tracked equivalence and require the documented cache opt-out; no single-flight coordination is claimed.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned parsed store owns entries/options and public/resident dependency provenance until its consumer releases it. Loader helpers wait for each evaluator child and defer temporary-directory cleanup on success/error; their background contexts provide no caller deadline or external cancellation, and cleanup errors are not surfaced. Memory evaluation entries live for the process and disk entries have no eviction policy here, growing with distinct versioned content/dependency payloads. This loader imposes no total config-byte, branch-population or evaluator-runtime bound.
func LoadConfigResolver(entry *PluginEntry, cwd, tsconfigPath string) (RuleResolver, error) {
  return loadConfigResolverForEntry(entry, cwd, tsconfigPath, true, os.Stat, nil)
}

// Failed loads retain the paths and observations needed to watch for repair.
// No partial policy or reusable evaluation enters the resident memo.
type configLoadError struct {
  error
  inputs   *ConfigStore
  observed []configDependencyFingerprint
}

func (e *configLoadError) Unwrap() error { return e.error }

func failedConfig(store *ConfigStore, err error) error {
  return &configLoadError{
    error: err,
    inputs: &ConfigStore{
      paths:            store.paths,
      directories:      store.directories,
      directoryEntries: store.directoryEntries,
    },
    observed: store.cache.dependencies,
  }
}

type configConflict struct {
  error
  directory string
}

func loadConfigResolverForEntry(
  entry *PluginEntry,
  cwd string,
  tsconfigPath string,
  useExplicitConfigDir bool,
  stat func(string) (os.FileInfo, error),
  proofs *configProofs,
) (RuleResolver, error) {
  if entry == nil {
    return RuleConfig{}, nil
  }
  inline := entry.Config
  if inline == nil {
    inline = map[string]any{}
  }
  resolutionRoot := tsconfigBaseDirForProject(cwd, tsconfigPath, useExplicitConfigDir)

  if configFileValue, ok := inline["configFile"]; ok {
    configFile, ok := configFileValue.(string)
    if !ok {
      return nil, fmt.Errorf("@ttsc/lint: \"configFile\" must be a string path, got %T", configFileValue)
    }
    if strings.TrimSpace(configFile) == "" {
      return nil, fmt.Errorf("@ttsc/lint: \"configFile\" must not be empty")
    }
    location := resolveConfigFilePathForProject(configFile, cwd, tsconfigPath, useExplicitConfigDir)
    return loadConfigResolver(location, resolutionRoot, proofs, nil)
  }

  origins := discoveryConfigBaseDirsForProject(cwd, tsconfigPath, useExplicitConfigDir)
  discovered, err := findLintConfigFromOrigins(origins, stat)
  if discovered == "" {
    var stop string
    if conflict, ok := err.(*configConflict); ok {
      stop = conflict.directory
    } else if err == nil {
      err = fmt.Errorf(
        "%w (searched upward from %s); create one or set \"configFile\" on the tsconfig plugin entry",
        errNoLintConfigFile,
        strings.Join(origins, ", then from "),
      )
    }
    store := &ConfigStore{}
    appendConfigDiscovery(store, origins, stop)
    return nil, failedConfig(store, err)
  }
  return loadConfigResolver(discovered, resolutionRoot, proofs, origins)
}

// appendConfigDiscovery records every directory the search for the config
// passed, with the config names it looked for there. A config created in any of
// them is nearer than the selected one, or competes with it.
func appendConfigDiscovery(store *ConfigStore, origins []string, found string) {
  if found != "" {
    found = filepath.Clean(found)
  }
  for _, origin := range origins {
    for directory := filepath.Clean(origin); ; {
      appendConfigDirectories(
        store,
        []string{directory},
        map[string][]string{directory: lintConfigFileNames},
      )
      if directory == found {
        return
      }
      parent := filepath.Dir(directory)
      if parent == directory {
        break
      }
      directory = parent
    }
  }
}

// loadConfigResolver loads and parses the lint config file at `location` into
// a *ConfigStore and returns it as a RuleResolver.
func loadConfigResolver(
  location string,
  resolutionRoot string,
  proofs *configProofs,
  origins []string,
) (RuleResolver, error) {
  evaluated, err := loadConfigFileEvaluationWithin(location, resolutionRoot, proofs)
  if err != nil {
    store := &ConfigStore{paths: []string{location}}
    appendConfigEvaluation(store, location, evaluated)
    appendConfigDiscovery(store, origins, filepath.Dir(location))
    return nil, failedConfig(store, err)
  }
  store, err := collectConfigStoreWithin(
    evaluated.value,
    filepath.Dir(location),
    location,
    resolutionRoot,
    proofs,
  )
  appendConfigEvaluation(store, location, evaluated)
  appendConfigDiscovery(store, origins, filepath.Dir(location))
  if err != nil {
    return nil, failedConfig(store, err)
  }
  return store, nil
}

// appendConfigEvaluation adds what the evaluation of the config at location
// read, for a watch and for the resident memo. A failed one has inputs too.
func appendConfigEvaluation(
  store *ConfigStore,
  location string,
  evaluated evaluatedConfigFile,
) {
  appendConfigPaths(store, evaluated.dependencies)
  appendConfigDirectories(store, evaluated.dependencyDirectories, evaluated.dependencyEntries)
  for _, dependency := range evaluated.dependencyDigests {
    dependency.Realpath = cloneConfigDependencyRealpath(dependency.Realpath)
    store.cache.dependencies = append(store.cache.dependencies, dependency)
  }
  // Executable configs carry their own pre/post dependency proof. The read of a
  // JSON config carries none, so its memo also needs the timestamp guard.
  if strings.EqualFold(filepath.Ext(location), ".json") {
    store.cache.files = append(store.cache.files, filepath.Clean(location))
  }
}

func appendConfigPaths(store *ConfigStore, paths []string) {
  for _, location := range paths {
    location = filepath.Clean(location)
    if !containsPath(store.paths, location) {
      store.paths = append(store.paths, location)
    }
  }
  sort.Strings(store.paths)
}

// appendConfigDirectories adds directories and unites the names that count in
// each. One contributor that needs a directory whole decides for all of them.
func appendConfigDirectories(
  store *ConfigStore,
  directories []string,
  entries map[string][]string,
) {
  for _, location := range directories {
    location = filepath.Clean(location)
    names, narrowed := entries[location]
    if containsPath(store.directories, location) {
      known, knownNarrowed := store.directoryEntries[location]
      if !narrowed || !knownNarrowed {
        delete(store.directoryEntries, location)
        continue
      }
      names = append(append([]string(nil), known...), names...)
    } else {
      store.directories = append(store.directories, location)
      if !narrowed {
        continue
      }
    }
    if store.directoryEntries == nil {
      store.directoryEntries = map[string][]string{}
    }
    names = append([]string(nil), names...)
    sort.Strings(names)
    store.directoryEntries[location] = slices.Compact(names)
  }
  sort.Strings(store.directories)
}

func findLintConfigFile(cwd, tsconfigPath string) (string, error) {
  return findLintConfigFileForProject(cwd, tsconfigPath, true, os.Stat)
}

func findLintConfigFileForProject(
  cwd string,
  tsconfigPath string,
  useExplicitConfigDir bool,
  stat func(string) (os.FileInfo, error),
) (string, error) {
  return findLintConfigFromOrigins(discoveryConfigBaseDirsForProject(cwd, tsconfigPath, useExplicitConfigDir), stat)
}

func findLintConfigFromOrigins(origins []string, stat func(string) (os.FileInfo, error)) (string, error) {
  for _, origin := range origins {
    discovered, err := findLintConfigFileFromWith(origin, stat)
    if err != nil {
      return "", err
    }
    if discovered != "" {
      return discovered, nil
    }
  }
  return "", nil
}

// lintConfigFileNames are the names discovery accepts in each directory.
var lintConfigFileNames = []string{
  "lint.config.json",
  "lint.config.js",
  "lint.config.mjs",
  "lint.config.cjs",
  "lint.config.ts",
  "lint.config.mts",
  "lint.config.cts",
  "ttsc-lint.config.json",
  "ttsc-lint.config.js",
  "ttsc-lint.config.mjs",
  "ttsc-lint.config.cjs",
  "ttsc-lint.config.ts",
  "ttsc-lint.config.mts",
  "ttsc-lint.config.cts",
}

// findLintConfigFileFromWith walks upward from `dir` and returns the first
// directory level holding exactly one lint config file. Two or more candidates
// in the same directory is ambiguous and a hard error; an exhausted walk
// returns "" so the caller can try the next discovery origin. A candidate that
// cannot be read is an error too, because the walk would take a farther config
// in its place. `discoverLintConfigFile` in createTtscPlugin.ts decides alike.
func findLintConfigFileFromWith(dir string, stat func(string) (os.FileInfo, error)) (string, error) {
  for {
    matches := make([]string, 0, 1)
    for _, name := range lintConfigFileNames {
      candidate := filepath.Join(dir, name)
      info, err := stat(candidate)
      if err != nil {
        if absentInput(err) {
          continue
        }
        return "", fmt.Errorf("@ttsc/lint: cannot read lint config file %s: %w", candidate, err)
      }
      if !info.IsDir() {
        matches = append(matches, candidate)
      }
    }
    if len(matches) > 1 {
      names := make([]string, 0, len(matches))
      for _, m := range matches {
        names = append(names, filepath.Base(m))
      }
      err := fmt.Errorf("@ttsc/lint: multiple lint config files found in %s (%s); set \"configFile\" explicitly", dir, strings.Join(names, ", "))
      return "", &configConflict{err, dir}
    }
    if len(matches) == 1 {
      return matches[0], nil
    }
    parent := filepath.Dir(dir)
    if parent == dir {
      return "", nil
    }
    dir = parent
  }
}

// pluginConfigDirEnv is the environment variable through which the ttsc
// launcher passes the project root that plugin config-file discovery and
// relative "configFile" resolution anchor at. It matters when the compiled
// tsconfig is a generated wrapper outside the project (e.g. @ttsc/unplugin's
// compiler-options overlay in the system temp directory) — the tsconfig
// directory then no longer identifies the project.
const pluginConfigDirEnv = driver.PluginConfigDirEnv

// explicitPluginConfigDir returns the launcher-provided config anchor from
// pluginConfigDirEnv, resolved against cwd, or "" when the channel is unset.
func explicitPluginConfigDir(cwd string) string {
  dir := strings.TrimSpace(os.Getenv(pluginConfigDirEnv))
  if dir == "" {
    return ""
  }
  if !filepath.IsAbs(dir) && cwd != "" {
    dir = filepath.Join(cwd, dir)
  }
  return filepath.Clean(dir)
}

// resolveConfigFilePath resolves a user-supplied config path to an absolute
// path. Absolute paths are returned unchanged; relative paths are joined to the
// tsconfig directory (or cwd when no tsconfig is set).
func resolveConfigFilePath(configPath, cwd, tsconfigPath string) string {
  return resolveConfigFilePathForProject(configPath, cwd, tsconfigPath, true)
}

func resolveConfigFilePathForProject(configPath, cwd, tsconfigPath string, useExplicitConfigDir bool) string {
  if filepath.IsAbs(configPath) {
    return configPath
  }
  return filepath.Join(tsconfigBaseDirForProject(cwd, tsconfigPath, useExplicitConfigDir), configPath)
}

// discoveryConfigBaseDirsForProject returns the ordered directories from which
// auto-discovery walks upward when no explicit config path is provided. The
// launcher's explicit project-root channel (pluginConfigDirEnv) is the single
// origin when set: it names the real project even when the tsconfig is a
// generated wrapper in a temp directory, and keeps the wrapper's temp-tree
// ancestry out of the walk. Otherwise the tsconfig directory comes first so
// that nested package configs are found relative to the tsconfig that
// triggered the lint run; the working directory follows as a fallback so a
// caller that points at an out-of-tree tsconfig still discovers the project's
// lint config instead of failing on the tsconfig dir's empty ancestry.
func discoveryConfigBaseDirsForProject(cwd, tsconfigPath string, useExplicitConfigDir bool) []string {
  if useExplicitConfigDir {
    if explicit := explicitPluginConfigDir(cwd); explicit != "" {
      return []string{explicit}
    }
  }
  origins := make([]string, 0, 2)
  if tsconfigPath != "" {
    resolvedTsconfig := tsconfigPath
    if !filepath.IsAbs(resolvedTsconfig) {
      resolvedTsconfig = filepath.Join(cwd, resolvedTsconfig)
    }
    origins = append(origins, filepath.Dir(resolvedTsconfig))
  }
  if cwd != "" && !containsPath(origins, cwd) {
    origins = append(origins, filepath.Clean(cwd))
  }
  return origins
}

// containsPath reports whether paths already holds candidate's cleaned spelling.
// Preserve distinct spellings even on Windows: directory case sensitivity and
// alias topology cannot be inferred from the operating system alone.
func containsPath(paths []string, candidate string) bool {
  cleaned := filepath.Clean(candidate)
  for _, existing := range paths {
    if existing == cleaned {
      return true
    }
  }
  return false
}

// tsconfigBaseDirForProject returns the base directory for relative config paths
// supplied in the tsconfig plugin entry. The launcher's explicit project-root
// channel (pluginConfigDirEnv) wins when set — the tsconfig may be a
// generated wrapper in a temp directory that no longer identifies the
// project — otherwise the directory containing the tsconfig is used, falling
// back to cwd when tsconfigPath is empty.
func tsconfigBaseDirForProject(cwd, tsconfigPath string, useExplicitConfigDir bool) string {
  if useExplicitConfigDir {
    if explicit := explicitPluginConfigDir(cwd); explicit != "" {
      return explicit
    }
  }
  if tsconfigPath == "" {
    return cwd
  }
  resolvedTsconfig := tsconfigPath
  if !filepath.IsAbs(resolvedTsconfig) {
    resolvedTsconfig = filepath.Join(cwd, resolvedTsconfig)
  }
  return filepath.Dir(resolvedTsconfig)
}

type configDependencyFingerprint struct {
  Path           string  `json:"path"`
  Digest         string  `json:"digest"`
  IdentityStable bool    `json:"identityStable"`
  Kind           string  `json:"kind"`
  Realpath       *string `json:"realpath"`
  Scope          string  `json:"scope"`
  // Entries maps the names a resolver probes in a directory to their `entry`
  // digests. It alone decides whether such a directory still holds; Digest
  // keeps the whole listing the evaluation saw. A directory without it was
  // needed whole.
  Entries map[string]string `json:"entries,omitempty"`
}

const (
  configDependencyCache        = "cache"
  configDependencyWatch        = "watch"
  configDependencyFile         = "file"
  configDependencyDir          = "directory"
  configDependencyEntry        = "entry"
  configDependencyOptionalFile = "optional-file"
)

type evaluatedConfigFile struct {
  value                 any
  dependencies          []string
  dependencyDirectories []string
  // dependencyEntries holds the names that count in a dependency directory. A
  // directory it does not name counts whole.
  dependencyEntries map[string][]string
  dependencyDigests []configDependencyFingerprint
  // environment holds the variables the evaluation asked for.
  environment configEnvironment
  // Private correlation only; cachedConfigEvaluation serializes none of it.
  traceInvocation *lintTraceInvocation
}

type cachedConfigEvaluation struct {
  Value        any                           `json:"value"`
  Dependencies []configDependencyFingerprint `json:"dependencies"`
  // DependenciesTracked states that Dependencies are complete. A record without
  // it is a miss.
  DependenciesTracked bool              `json:"dependenciesTracked"`
  Environment         configEnvironment `json:"environment"`
}

// loadConfigFileEvaluationWithin loads and deserializes a lint config file at
// location. The extension decides the format: .json is parsed natively,
// .js/.cjs/.mjs run through a Node subprocess and .ts/.cts/.mts through ttsx.
// The two subprocess-backed forms go through a cache, so a monorepo build,
// which spawns one ttsc process per package, evaluates a shared config once.
// An evaluation kept for another package of the check answers while its inputs
// stand by proofs.
func loadConfigFileEvaluationWithin(
  location string,
  resolutionRoot string,
  proofs *configProofs,
) (evaluatedConfigFile, error) {
  if strings.TrimSpace(resolutionRoot) == "" {
    resolutionRoot = filepath.Dir(location)
  }
  if absolute, err := filepath.Abs(resolutionRoot); err == nil {
    resolutionRoot = absolute
  }
  resolutionRoot = filepath.Clean(resolutionRoot)
  ext := strings.ToLower(filepath.Ext(location))
  switch ext {
  case ".json":
    return loadJSONConfigEvaluation(location)
  case ".js", ".cjs", ".mjs":
    return loadCachedConfigEvaluationForRoot(
      proofs,
      location,
      resolutionRoot,
      func(location string) (evaluatedConfigFile, error) {
        return loadScriptConfigEvaluationWithin(location, resolutionRoot, proofs.evaluations().run)
      },
    )
  case ".ts", ".cts", ".mts":
    // The root is no part of the answer, so the packages of a workspace share
    // one evaluation of their config. A script config above keeps its root: its
    // process starts in the directory of the check and receives the root.
    return loadCachedConfigEvaluation(
      proofs,
      location,
      func(location string) (evaluatedConfigFile, error) {
        return loadTypeScriptConfigEvaluationWithin(location, resolutionRoot, proofs.evaluations().run)
      },
    )
  default:
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: unsupported config file extension %q for %s", ext, location)
  }
}

// parseSeverity converts a raw config value to a Severity. Accepts the string
// literals "off", "warn"/"warning", "error" and the numeric equivalents 0, 1,
// 2 (the ESLint convention). Any other value is a hard error — there is no
