//go:build !js || !wasm

package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "fmt"
  "iter"
  "os"
  "path/filepath"
  "slices"
  "sort"
  "strings"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
  "go.yaml.in/yaml/v3"
)

var missingOptionalWorkspaceDigest = func() string {
  sum := sha256.Sum256([]byte("missing\x00"))
  return hex.EncodeToString(sum[:])
}()

// siblingLintState holds the resident rule/engine memo, per-file lint cache,
// and whole-sibling result cache for one reached sibling workspace package.
type siblingLintState struct {
  rules            residentRuleCache
  engine           *Engine
  engineGeneration uint64
  engineSerial     bool
  engineCwd        string
  engineBuilds     int
  fileCache        residentFileLintCache

  cachedEngine   *Engine
  cachedFiles    []*shimast.SourceFile
  cachedFindings []*Finding
  cachedUnknown  []string
  cachedValid    bool
  wholeHits      atomic.Int64
}

func (s *siblingLintState) clear() {
  if s == nil {
    return
  }
  s.resetEngine()
}

func (s *siblingLintState) resetEngine() {
  if s == nil {
    return
  }
  s.engine = nil
  s.engineGeneration = 0
  s.fileCache.clear()
  s.clearWholeCache()
}

func (s *siblingLintState) clearWholeCache() {
  s.cachedEngine = nil
  s.cachedFiles = nil
  s.cachedFindings = nil
  s.cachedUnknown = nil
  s.cachedValid = false
}

func (s *siblingLintState) invalidateTypeFindings() {
  if s == nil {
    return
  }
  s.fileCache.invalidateTypeFindings()
  s.clearWholeCache()
}

func (s *siblingLintState) prune(live []*shimast.SourceFile) {
  if s == nil {
    return
  }
  s.fileCache.prune(live)
  if !s.cachedValid || len(s.cachedFiles) == 0 {
    return
  }
  keep := make(map[*shimast.SourceFile]struct{}, len(live))
  for _, file := range live {
    if file != nil {
      keep[file] = struct{}{}
    }
  }
  for _, file := range s.cachedFiles {
    if _, ok := keep[file]; !ok {
      s.clearWholeCache()
      return
    }
  }
}

func (s *siblingLintState) canReuseWholeSibling(
  engine *Engine,
  files []*shimast.SourceFile,
  affected affectedFileSet,
) bool {
  if s == nil || !s.cachedValid || s.cachedEngine != engine {
    return false
  }
  if engine.hasActiveProjectRules || engine.hasUncacheableRules {
    return false
  }
  if !slices.Equal(s.cachedFiles, files) {
    return false
  }
  if engine.hasTypeScopedRules && affected.intersects(files) {
    return false
  }
  return true
}

func (s *siblingLintState) acquireEngine(
  entry *PluginEntry,
  siblingDir string,
  siblingConfig string,
  serial bool,
  stat func(string) (os.FileInfo, error),
) (RuleResolver, *Engine, error) {
  rules, generation, err := s.rules.acquireEntry(entry, siblingDir, siblingConfig, false, stat)
  if err != nil {
    s.resetEngine()
    return nil, nil, err
  }
  if s.engine != nil &&
    generation != 0 &&
    s.engineGeneration == generation &&
    s.engineSerial == serial &&
    s.engineCwd == siblingDir {
    s.engine.resetUnknownDirectives()
    return rules, s.engine, nil
  }
  engine := NewEngineWithResolver(rules)
  if err := engine.ConfigError(); err != nil {
    s.resetEngine()
    return nil, nil, err
  }
  engine.SetSerial(serial)
  engine.SetCurrentDirectory(siblingDir)
  s.engineBuilds++
  if generation != 0 {
    s.engine = engine
    s.engineGeneration = generation
    s.engineSerial = serial
    s.engineCwd = siblingDir
  } else {
    s.resetEngine()
  }
  s.clearWholeCache()
  return rules, engine, nil
}

// runSiblingWorkspaceLint lints each reached sibling workspace package's files
// directly on the consumer's single TypeScript-Go Program and Checker using
// ONLY the sibling's own @ttsc/lint plugin configuration (never its
// compilerOptions). A sibling requiring a Go contributor not compiled into this
// binary falls back to WorkspaceConfigs delegation.
func runSiblingWorkspaceLint(
  prog *program,
  consumerEngine *Engine,
  workspace *workspaceProjects,
  consulted *consultedWorkspaceInputs,
  siblings map[string][]*shimast.SourceFile,
) ([]*Finding, []string, error) {
  if len(siblings) == 0 {
    return nil, nil, nil
  }
  configs := make([]string, 0, len(siblings))
  for config := range siblings {
    configs = append(configs, config)
  }
  sort.Strings(configs)

  var allFindings []*Finding
  var allUnknown []string
  unknownSeen := make(map[string]struct{})
  addUnknown := func(names []string) {
    for _, name := range names {
      if _, dup := unknownSeen[name]; dup {
        continue
      }
      unknownSeen[name] = struct{}{}
      allUnknown = append(allUnknown, name)
    }
  }

  serial := consumerEngine != nil && consumerEngine.serial
  for _, siblingConfig := range configs {
    siblingFiles := siblings[siblingConfig]
    if len(siblingFiles) == 0 {
      continue
    }
    entry, enabled, err := resolveSiblingLintPlugin(siblingConfig, consulted)
    if err != nil {
      return nil, nil, err
    }
    if !enabled {
      // Sibling does not have @ttsc/lint enabled: skip linting its files
      // without applying consumer rules and without delegating it.
      if prog.siblingStates != nil {
        delete(prog.siblingStates, siblingConfig)
      }
      continue
    }
    siblingDir := filepath.Dir(siblingConfig)
    var rules RuleResolver
    var sibEngine *Engine
    var sibState *siblingLintState
    if prog.siblingStates != nil {
      sibState = prog.siblingStates[siblingConfig]
      if sibState == nil {
        sibState = &siblingLintState{}
        prog.siblingStates[siblingConfig] = sibState
      }
      rules, sibEngine, err = sibState.acquireEngine(entry, siblingDir, siblingConfig, serial, consulted.Stat)
    } else {
      rules, err = loadRulesForEntry(entry, siblingDir, siblingConfig, false, consulted.Stat)
      if err == nil {
        sibEngine = NewEngineWithResolver(rules)
        if cfgErr := sibEngine.ConfigError(); cfgErr != nil {
          err = cfgErr
        } else {
          sibEngine.SetSerial(serial)
          sibEngine.SetCurrentDirectory(siblingDir)
        }
      }
    }
    if err != nil {
      return nil, nil, err
    }

    // Record all sibling lint.config.* dependencies into both checkObservations
    // (persistent cache proofs) and consultedWorkspaceInputs (watch invalidation).
    prog.appendRuleConfigInputs(rules)
    recordRuleConfigWorkspaceInputs(consulted, rules)

    // Only delegate if this sibling requires a Go contributor not compiled
    // into the current binary.
    if missingCompiledContributor(rules, sibEngine) {
      workspace.recordDelegated(siblingConfig)
      continue
    }

    // Ensure a checker is available if the sibling's Engine requires one.
    if sibEngine.needsStandalone && prog.checker == nil {
      if prog.borrowedChecker {
        return nil, nil, errors.New("@ttsc/lint: the loaded Program has no checker")
      }
      if prog.tsProgram != nil {
        prog.checker, _ = shimchecker.NewChecker(prog.tsProgram, nil)
      }
    } else if sibEngine.needsTypeChecker && prog.borrowedChecker && prog.checker == nil {
      return nil, nil, errors.New("@ttsc/lint: the loaded Program has no checker")
    }

    // Lazily compute the Program's affected file set only when a sibling
    // actually enables type-scoped rules (AST-only siblings pay zero graph cost).
    affected := allFilesAffected()
    if sibEngine.hasTypeScopedRules && prog.affectedFn != nil {
      affected = prog.affectedFiles()
    }

    // Whole-sibling O(1) fast path when the sibling is completely unaffected.
    if sibState != nil && sibState.canReuseWholeSibling(sibEngine, siblingFiles, affected) {
      sibState.wholeHits.Add(1)
      allFindings = append(allFindings, sibState.cachedFindings...)
      addUnknown(sibState.cachedUnknown)
      continue
    }

    physicalConfig := realProjectPath(siblingConfig)
    physicalDir := filepath.Dir(physicalConfig)
    siblingIdentity := normalizeProjectIdentity(publicrule.ProjectIdentity{
      InvocationCwd:       siblingDir,
      LogicalConfigPath:   siblingConfig,
      LogicalProjectRoot:  siblingDir,
      PhysicalConfigPath:  physicalConfig,
      PhysicalProjectRoot: physicalDir,
    }, siblingDir, siblingConfig)

    var sibFileCache *residentFileLintCache
    if sibState != nil {
      sibState.fileCache.prepare(sibEngine, siblingDir)
      sibFileCache = &sibState.fileCache
    }

    siblingCycle := sibEngine.evaluateProject(siblingIdentity, siblingFiles, prog.checker, prog.projectInputReaders()...)
    fileFindings := prog.runFileRulesFor(sibEngine, siblingFiles, siblingDir, siblingCycle.results, sibFileCache, affected)
    projectFindings := siblingCycle.finalize()
    sibFindings := make([]*Finding, 0, len(projectFindings)+len(fileFindings))
    sibFindings = append(sibFindings, projectFindings...)
    sibFindings = append(sibFindings, fileFindings...)

    sibUnknown := sibEngine.UnknownRules()
    if sibState != nil {
      if !sibEngine.hasActiveProjectRules && !sibEngine.hasUncacheableRules && !hasEngineFailure(sibFindings) {
        sibState.cachedEngine = sibEngine
        sibState.cachedFiles = append([]*shimast.SourceFile(nil), siblingFiles...)
        sibState.cachedFindings = append([]*Finding(nil), sibFindings...)
        sibState.cachedUnknown = append([]string(nil), sibUnknown...)
        sibState.cachedValid = true
      } else {
        sibState.clearWholeCache()
      }
    }

    allFindings = append(allFindings, sibFindings...)
    addUnknown(sibUnknown)
  }
  sort.Strings(allUnknown)
  return allFindings, allUnknown, nil
}

func hasEngineFailure(findings []*Finding) bool {
  for _, f := range findings {
    if f != nil && f.engineFailure {
      return true
    }
  }
  return false
}

// missingCompiledContributor reports whether an active unknown rule in engine
// belongs to a Go contributor plugin declared in resolver's lint config, which
// means this binary does not have that contributor compiled in and must fall
// back to launcher delegation for that sibling. Genuine typos in configs
// without matching declared plugins return false so warnUnknownRules reports
// them normally.
func missingCompiledContributor(resolver RuleResolver, engine *Engine) bool {
  if engine == nil || len(engine.unknown) == 0 {
    return false
  }
  namespaces, pluginRules := declaredPluginMetadataOf(resolver)
  if len(namespaces) == 0 && len(pluginRules) == 0 {
    return false
  }
  for _, name := range engine.unknown {
    if _, ok := pluginRules[name]; ok {
      return true
    }
    if ns, _, hasSlash := strings.Cut(name, "/"); hasSlash {
      if _, ok := namespaces[ns]; ok {
        return true
      }
    }
  }
  return false
}

// recordRuleConfigWorkspaceInputs mirrors the sibling lint config's file and
// optional-file fingerprints into consultedWorkspaceInputs so watch mode
// observes every sibling config edit.
func recordRuleConfigWorkspaceInputs(consulted *consultedWorkspaceInputs, resolver RuleResolver) {
  if consulted == nil || resolver == nil {
    return
  }
  state := ruleConfigState(resolver)
  for _, dep := range state.dependencies {
    switch dep.Kind {
    case configDependencyFile:
      if len(dep.Digest) == 64 {
        consulted.record(dep.Path, "sha256:"+dep.Digest, true)
      }
    case configDependencyOptionalFile:
      switch {
      case dep.Digest == missingOptionalWorkspaceDigest:
        consulted.record(dep.Path, "missing", false)
      case dep.Digest == observedDirectoryDigest:
        consulted.record(dep.Path, "directory", false)
      case len(dep.Digest) == 64:
        consulted.record(dep.Path, "sha256:"+dep.Digest, true)
      }
    }
  }
}

// resolveSiblingLintPlugin resolves ONLY a sibling workspace package's
// @ttsc/lint plugin configuration (never its compilerOptions):
//  1. Inspect sibling's tsconfig.json and its extends chain for an explicit
//     @ttsc/lint entry in compilerOptions.plugins (honoring enabled: false
//     and configFile).
//  2. Otherwise inspect sibling's nearest package.json (dependencies,
//     devDependencies, optionalDependencies, peerDependencies) for @ttsc/lint.
func resolveSiblingLintPlugin(
  siblingConfig string,
  consulted *consultedWorkspaceInputs,
) (*PluginEntry, bool, error) {
  resolved, err := readTsconfigPlugins(
    siblingConfig,
    consulted,
    make(map[string]struct{}),
    make(map[string]tsconfigPluginsResult),
  )
  if err != nil {
    return nil, false, err
  }
  for _, item := range resolved.plugins {
    transform, ok := item.config["transform"].(string)
    if !ok || strings.TrimSpace(transform) == "" {
      continue
    }
    if !isLintPluginTransform(transform, item.baseDir, consulted) {
      continue
    }
    if enabled, ok := item.config["enabled"].(bool); ok && !enabled {
      return nil, false, nil
    }
    if err := validateSiblingLintPluginEntry(item.config); err != nil {
      return nil, false, err
    }
    return &PluginEntry{
      Name:   "@ttsc/lint",
      Stage:  "check",
      Config: item.config,
    }, true, nil
  }

  // No explicit @ttsc/lint entry in tsconfig.json; check nearest package.json.
  hasLintDep, err := packageManifestDeclaresLint(filepath.Dir(siblingConfig), consulted)
  if err != nil {
    return nil, false, err
  }
  if !hasLintDep {
    return nil, false, nil
  }
  return &PluginEntry{
    Name:   "@ttsc/lint",
    Stage:  "check",
    Config: map[string]any{},
  }, true, nil
}

func validateSiblingLintPluginEntry(entry map[string]any) error {
  for key := range entry {
    switch key {
    case "transform", "enabled", "configFile":
      continue
    default:
      return fmt.Errorf(
        "@ttsc/lint: tsconfig plugin entry contains unsupported key %q; only \"transform\", \"enabled\", and \"configFile\" are accepted",
        key,
      )
    }
  }
  return nil
}

func isLintPluginTransform(transform, baseDir string, consulted *consultedWorkspaceInputs) bool {
  normalized := strings.ReplaceAll(strings.TrimSpace(transform), "\\", "/")
  if normalized == "@ttsc/lint" || strings.HasPrefix(normalized, "@ttsc/lint/") {
    return true
  }
  if !filepath.IsAbs(transform) && normalized != "." && normalized != ".." &&
    !strings.HasPrefix(normalized, "./") && !strings.HasPrefix(normalized, "../") {
    return false
  }
  resolved := transform
  if !filepath.IsAbs(resolved) {
    resolved = filepath.Join(baseDir, filepath.FromSlash(normalized))
  }
  resolved = filepath.Clean(resolved)
  start := resolved
  if info, err := consulted.Stat(resolved); err != nil || !info.IsDir() {
    start = filepath.Dir(resolved)
  }
  for dir := start; ; dir = filepath.Dir(dir) {
    pkgPath := filepath.Join(dir, "package.json")
    info, err := consulted.Stat(pkgPath)
    if err == nil && info.Mode().IsRegular() {
      data, readErr := consulted.ReadFile(pkgPath)
      if readErr != nil {
        return false
      }
      var manifest struct {
        Name string `json:"name"`
      }
      if packagemanifest.Unmarshal(data, &manifest) == nil {
        return manifest.Name == "@ttsc/lint"
      }
      return false
    }
    if dir == filepath.Dir(dir) {
      return false
    }
  }
}

func packageManifestDeclaresLint(pkgDir string, consulted *consultedWorkspaceInputs) (bool, error) {
  dir := filepath.Clean(pkgDir)
  pkgPath := filepath.Join(dir, "package.json")
  if info, err := consulted.Stat(pkgPath); err == nil && info.Mode().IsRegular() {
    data, readErr := consulted.ReadFile(pkgPath)
    if readErr != nil {
      return false, fmt.Errorf("@ttsc/lint: read %s: %w", pkgPath, readErr)
    }
    var manifest struct {
      Dependencies         map[string]any `json:"dependencies"`
      DevDependencies      map[string]any `json:"devDependencies"`
      OptionalDependencies map[string]any `json:"optionalDependencies"`
      PeerDependencies     map[string]any `json:"peerDependencies"`
    }
    if err := packagemanifest.Unmarshal(data, &manifest); err != nil {
      return false, fmt.Errorf("@ttsc/lint: parse %s: %w", pkgPath, err)
    }
    for _, deps := range []map[string]any{
      manifest.Dependencies,
      manifest.DevDependencies,
      manifest.OptionalDependencies,
      manifest.PeerDependencies,
    } {
      if _, ok := deps["@ttsc/lint"]; ok {
        return true, nil
      }
    }
    return false, nil
  }
  yamlPath := filepath.Join(dir, "package.yaml")
  if info, err := consulted.Stat(yamlPath); err == nil && info.Mode().IsRegular() {
    data, readErr := consulted.ReadFile(yamlPath)
    if readErr != nil {
      return false, fmt.Errorf("@ttsc/lint: read %s: %w", yamlPath, readErr)
    }
    var manifest struct {
      Dependencies         map[string]any `yaml:"dependencies"`
      DevDependencies      map[string]any `yaml:"devDependencies"`
      OptionalDependencies map[string]any `yaml:"optionalDependencies"`
      PeerDependencies     map[string]any `yaml:"peerDependencies"`
    }
    if err := yaml.Unmarshal(data, &manifest); err != nil {
      return false, fmt.Errorf("@ttsc/lint: parse %s: %w", yamlPath, err)
    }
    for _, deps := range []map[string]any{
      manifest.Dependencies,
      manifest.DevDependencies,
      manifest.OptionalDependencies,
      manifest.PeerDependencies,
    } {
      if _, ok := deps["@ttsc/lint"]; ok {
        return true, nil
      }
    }
    return false, nil
  }
  return false, nil
}

type tsconfigPluginItem struct {
  baseDir string
  config  map[string]any
}

type tsconfigPluginsResult struct {
  pluginsDeclared bool
  plugins         []tsconfigPluginItem
}

type orderedJSONMap interface {
  Get(string) (any, bool)
  Entries() iter.Seq2[string, any]
}

// readTsconfigPlugins parses ONLY the extends chain and compilerOptions.plugins
// array of a tsconfig.json using TypeScript-Go's JSONC parser, recording every
// read and probed candidate path in consulted.
func readTsconfigPlugins(
  configPath string,
  consulted *consultedWorkspaceInputs,
  active map[string]struct{},
  completed map[string]tsconfigPluginsResult,
) (tsconfigPluginsResult, error) {
  canonical := realProjectPath(configPath)
  if _, cycling := active[canonical]; cycling {
    return tsconfigPluginsResult{}, fmt.Errorf("@ttsc/lint: circular tsconfig extends detected: %s", canonical)
  }
  if cached, ok := completed[canonical]; ok {
    return cached, nil
  }
  data, err := consulted.ReadFile(configPath)
  if err != nil {
    return tsconfigPluginsResult{}, fmt.Errorf("@ttsc/lint: read %s: %w", configPath, err)
  }
  norm := shimtspath.NormalizePath(configPath)
  raw, diags := tsoptions.ParseConfigFileTextToJson(norm, shimtspath.PathKey(norm), string(packagemanifest.Text(data)))
  if len(diags) > 0 {
    return tsconfigPluginsResult{}, fmt.Errorf("@ttsc/lint: parse %s: %s", configPath, diags[0].String())
  }
  active[canonical] = struct{}{}
  defer delete(active, canonical)

  rootObj, ok := jsonObjectFromParsed(raw)
  if !ok {
    result := tsconfigPluginsResult{}
    completed[canonical] = result
    return result, nil
  }

  var base tsconfigPluginsResult
  if extendsRaw, hasExtends := rootObj["extends"]; hasExtends && extendsRaw != nil {
    var specifiers []string
    switch typed := extendsRaw.(type) {
    case string:
      specifiers = []string{typed}
    case []any:
      for _, item := range typed {
        if s, ok := item.(string); ok {
          specifiers = append(specifiers, s)
        }
      }
    }
    for _, specifier := range specifiers {
      target, found := resolveSiblingTsconfigExtends(configPath, specifier, consulted)
      if !found {
        continue
      }
      inherited, err := readTsconfigPlugins(target, consulted, active, completed)
      if err != nil {
        return tsconfigPluginsResult{}, err
      }
      if inherited.pluginsDeclared {
        base.pluginsDeclared = true
        base.plugins = inherited.plugins
      }
    }
  }

  result := base
  if coRaw, hasCO := rootObj["compilerOptions"]; hasCO {
    if coObj, ok := jsonObjectFromParsed(coRaw); ok {
      if pluginsRaw, hasPlugins := coObj["plugins"]; hasPlugins {
        if list, ok := pluginsRaw.([]any); ok {
          ownDir := filepath.Dir(canonical)
          own := make([]tsconfigPluginItem, 0, len(list))
          for _, item := range list {
            if obj, ok := jsonObjectFromParsed(item); ok {
              own = append(own, tsconfigPluginItem{baseDir: ownDir, config: obj})
            }
          }
          result = tsconfigPluginsResult{
            pluginsDeclared: true,
            plugins:         own,
          }
        }
      }
    }
  }
  completed[canonical] = result
  return result, nil
}

func resolveSiblingTsconfigExtends(
  declaringConfig string,
  specifier string,
  consulted *consultedWorkspaceInputs,
) (string, bool) {
  norm := strings.ReplaceAll(specifier, "\\", "/")
  isFilePath := filepath.IsAbs(norm) ||
    norm == "." ||
    norm == ".." ||
    strings.HasPrefix(norm, "./") ||
    strings.HasPrefix(norm, "../")
  if isFilePath {
    location := filepath.FromSlash(norm)
    if !filepath.IsAbs(location) {
      location = filepath.Join(filepath.Dir(declaringConfig), location)
    }
    location = filepath.Clean(location)
    candidates := []string{location}
    if !strings.HasSuffix(strings.ToLower(location), ".json") {
      candidates = append(candidates, location+".json")
    }
    for _, candidate := range candidates {
      if info, err := consulted.Stat(candidate); err == nil && info.Mode().IsRegular() {
        return candidate, true
      }
    }
    return "", false
  }

  // Bare package extends: walk ancestor node_modules.
  pkgName, subpath := splitPackageExtendsSpecifier(norm)
  if pkgName == "" {
    return "", false
  }
  for dir := filepath.Dir(declaringConfig); ; dir = filepath.Dir(dir) {
    pkgDir := filepath.Join(dir, "node_modules", filepath.FromSlash(pkgName))
    if subpath == "" {
      pkgManifest := filepath.Join(pkgDir, "package.json")
      if info, err := consulted.Stat(pkgManifest); err == nil && info.Mode().IsRegular() {
        if data, readErr := consulted.ReadFile(pkgManifest); readErr == nil {
          var manifest struct {
            Tsconfig string `json:"tsconfig"`
          }
          if packagemanifest.Unmarshal(data, &manifest) == nil && manifest.Tsconfig != "" {
            target := filepath.Clean(filepath.Join(pkgDir, filepath.FromSlash(manifest.Tsconfig)))
            candidates := []string{target}
            if !strings.HasSuffix(strings.ToLower(target), ".json") {
              candidates = append(candidates, target+".json")
            }
            for _, candidate := range candidates {
              if cInfo, cErr := consulted.Stat(candidate); cErr == nil && cInfo.Mode().IsRegular() {
                return candidate, true
              }
            }
          }
        }
      }
      candidate := filepath.Join(pkgDir, "tsconfig.json")
      if info, err := consulted.Stat(candidate); err == nil && info.Mode().IsRegular() {
        return candidate, true
      }
    } else {
      base := filepath.Join(pkgDir, filepath.FromSlash(subpath))
      candidates := []string{base}
      if !strings.HasSuffix(strings.ToLower(base), ".json") {
        candidates = append(candidates, base+".json")
      }
      for _, candidate := range candidates {
        if info, err := consulted.Stat(candidate); err == nil && info.Mode().IsRegular() {
          return candidate, true
        }
      }
    }
    if dir == filepath.Dir(dir) {
      return "", false
    }
  }
}

func splitPackageExtendsSpecifier(specifier string) (pkgName, subpath string) {
  parts := strings.Split(specifier, "/")
  if strings.HasPrefix(specifier, "@") {
    if len(parts) < 2 {
      return "", ""
    }
    return parts[0] + "/" + parts[1], strings.Join(parts[2:], "/")
  }
  return parts[0], strings.Join(parts[1:], "/")
}

// jsonObjectFromParsed converts either a *collections.OrderedMap[string, any]
// (returned by tsoptions.ParseConfigFileTextToJson) or map[string]any into a
// plain Go map recursively so plugin entry values keep standard Go JSON types.
func jsonObjectFromParsed(value any) (map[string]any, bool) {
  switch typed := value.(type) {
  case map[string]any:
    out := make(map[string]any, len(typed))
    for k, v := range typed {
      out[k] = normalizeParsedJSONValue(v)
    }
    return out, true
  case orderedJSONMap:
    if typed == nil {
      return nil, false
    }
    out := make(map[string]any)
    for k, v := range typed.Entries() {
      out[k] = normalizeParsedJSONValue(v)
    }
    return out, true
  default:
    return nil, false
  }
}

func normalizeParsedJSONValue(value any) any {
  if obj, ok := jsonObjectFromParsed(value); ok {
    return obj
  }
  if list, ok := value.([]any); ok {
    out := make([]any, len(list))
    for i, item := range list {
      out[i] = normalizeParsedJSONValue(item)
    }
    return out
  }
  return value
}
