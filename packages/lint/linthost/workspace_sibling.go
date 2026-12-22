//go:build !js || !wasm

package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "fmt"
  "iter"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync"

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

func (s *siblingLintState) canReuseWholeSibling(
  engine *Engine,
  files []*shimast.SourceFile,
  affected affectedFileSet,
  targets uint64,
  projects func() bool,
) bool {
  if s == nil || !s.cachedValid || s.cachedEngine != engine {
    return false
  }
  if engine.hasUncacheableRules {
    return false
  }
  if engine.hasObservedRules && s.cachedTargets != targets {
    return false
  }
  if !slices.Equal(s.cachedFiles, files) {
    return false
  }
  if engine.hasTypeScopedRules && affected.intersects(files) {
    return false
  }
  return !engine.hasActiveProjectRules || projects()
}

// loadSiblingRules returns the sibling's rules and their generation, which is 0
// without a resident state or a proof. State may be nil.
func (s *siblingLintState) loadSiblingRules(
  entry *PluginEntry,
  siblingConfig string,
  stat func(string) (os.FileInfo, error),
) (RuleResolver, uint64, error) {
  siblingDir := filepath.Dir(siblingConfig)
  if s == nil {
    rules, err := loadRulesForEntry(entry, siblingDir, siblingConfig, false, stat)
    return rules, 0, err
  }
  return s.rules.acquireEntry(entry, siblingDir, siblingConfig, false, stat)
}

// acquireEngine returns the engine of rules, reusing the previous one while
// their generation is unchanged. State may be nil.
func (s *siblingLintState) acquireEngine(rules RuleResolver, generation uint64, siblingDir string, serial bool) (*Engine, error) {
  if s != nil &&
    s.engine != nil &&
    generation != 0 &&
    s.engineGeneration == generation &&
    s.engineSerial == serial &&
    s.engineCwd == siblingDir {
    s.engine.resetUnknownDirectives()
    return s.engine, nil
  }
  engine := NewEngineWithResolver(rules)
  if err := engine.ConfigError(); err != nil {
    s.resetEngine()
    return nil, err
  }
  engine.SetSerial(serial)
  engine.SetCurrentDirectory(siblingDir)
  if s == nil {
    return engine, nil
  }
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
  return engine, nil
}

// siblingConfigLoads bounds the sibling configurations loaded at the same
// time. A TypeScript configuration without a valid evaluation starts its own
// compiler, which uses several threads.
const siblingConfigLoads = 4

// siblingLint is one reached sibling workspace package in one cycle.
type siblingLint struct {
  config string
  files  []*shimast.SourceFile
  entry  *PluginEntry
  state  *siblingLintState

  rules      RuleResolver
  generation uint64

  // run is nil when the package's previous result was reused.
  run      *packageRun
  findings []*Finding
  unknown  []string
}

// loadSiblings resolves the lint entry and rules of every reached package that
// enables @ttsc/lint, in config path order. With an error it returns the packages
// before the first failing one, and it starts no further load after a failure.
func loadSiblings(
  prog *program,
  consulted *consultedWorkspaceInputs,
  siblings map[string][]*shimast.SourceFile,
) ([]*siblingLint, error) {
  var lints []*siblingLint
  var entryErr error
  tsconfigCache := make(map[string]tsconfigPluginsResult, len(siblings))
  for _, config := range slices.Sorted(maps.Keys(siblings)) {
    if len(siblings[config]) == 0 {
      continue
    }
    entry, enabled, err := resolveSiblingLintPlugin(config, consulted, tsconfigCache)
    if err != nil {
      entryErr = err
      break
    }
    if !enabled {
      // Sibling does not have @ttsc/lint enabled: skip linting its files
      // without applying consumer rules and without delegating it.
      if prog.siblingStates != nil {
        delete(prog.siblingStates, config)
      }
      continue
    }
    lint := &siblingLint{config: config, files: siblings[config], entry: entry}
    if prog.siblingStates != nil {
      if lint.state = prog.siblingStates[config]; lint.state == nil {
        lint.state = &siblingLintState{}
        prog.siblingStates[config] = lint.state
      }
    }
    lints = append(lints, lint)
  }
  loaded, err := loadSiblingsTogether(lints, runWorkers, func(lint *siblingLint) error {
    var err error
    lint.rules, lint.generation, err = lint.state.loadSiblingRules(lint.entry, lint.config, consulted.Stat)
    if err != nil {
      lint.state.resetEngine()
    }
    return err
  })
  if err != nil {
    return loaded, err
  }
  return loaded, entryErr
}

// loadSiblingsTogether calls load for every package, at most siblingConfigLoads
// at once, because each may wait for a process that evaluates a config. A
// failure starts no further load behind it. The error of the first failed
// package in the given order is returned with the packages before it, which are
// all loaded. run calls its task for every index, in any order.
func loadSiblingsTogether(
  lints []*siblingLint,
  run func(workers, count int, task func(int)),
  load func(*siblingLint) error,
) ([]*siblingLint, error) {
  var mu sync.Mutex
  first, failure := len(lints), error(nil)
  run(siblingConfigLoads, len(lints), func(i int) {
    mu.Lock()
    behind := i > first
    mu.Unlock()
    if behind {
      return
    }
    if err := load(lints[i]); err != nil {
      mu.Lock()
      defer mu.Unlock()
      if i < first {
        first, failure = i, err
      }
    }
  })
  return lints[:first], failure
}

// runWorkspaceLint lints the consumer's files and each reached sibling
// workspace package's files directly on the consumer's single TypeScript-Go
// Program. A sibling uses ONLY its own @ttsc/lint plugin configuration (never
// its compilerOptions). A sibling requiring a Go contributor not compiled into
// this binary falls back to WorkspaceConfigs delegation.
//
// All packages share one set of workers. Findings keep the consumer first and
// the siblings in config path order.
func runWorkspaceLint(
  prog *program,
  consumerEngine *Engine,
  consumerFiles []*shimast.SourceFile,
  workspace *workspaceProjects,
  consulted *consultedWorkspaceInputs,
  siblings map[string][]*shimast.SourceFile,
) ([]*Finding, []string, error) {
  lints, loadErr := loadSiblings(prog, consulted, siblings)
  serial := consumerEngine.serial
  linted := lints[:0]
  for _, lint := range lints {
    delegated, err := lint.prepare(prog, consulted, serial)
    if err != nil {
      return nil, nil, err
    }
    if delegated {
      workspace.recordDelegated(lint.config)
      continue
    }
    linted = append(linted, lint)
  }
  // Packages before the failing one report their own errors first.
  if loadErr != nil {
    return nil, nil, loadErr
  }

  consumer := prog.consumerRun(consumerEngine, consumerFiles)
  runs := []*packageRun{consumer}
  for _, lint := range linted {
    if lint.run != nil {
      runs = append(runs, lint.run)
    }
  }
  prog.runPackages(runs)

  findings := consumer.findings
  unknown := make(map[string]struct{})
  for _, lint := range linted {
    lint.finish(prog.importTargetVersion())
    findings = append(findings, lint.findings...)
    for _, name := range lint.unknown {
      unknown[name] = struct{}{}
    }
  }
  return findings, slices.Sorted(maps.Keys(unknown)), nil
}

// prepare builds the package's engine and decides what the cycle must run. It
// reports whether the package needs another lint binary.
func (l *siblingLint) prepare(prog *program, consulted *consultedWorkspaceInputs, serial bool) (delegated bool, err error) {
  siblingDir := filepath.Dir(l.config)
  engine, err := l.state.acquireEngine(l.rules, l.generation, siblingDir, serial)
  if err != nil {
    return false, err
  }

  // Record all sibling lint.config.* dependencies into both checkObservations
  // (persistent cache proofs) and consultedWorkspaceInputs (watch invalidation).
  prog.appendRuleConfigInputs(l.rules)
  recordRuleConfigWorkspaceInputs(consulted, l.rules)

  // Only delegate if this sibling requires a Go contributor not compiled
  // into the current binary.
  if missingCompiledContributor(l.rules, engine) {
    return true, nil
  }

  // Ensure a checker is available if the sibling's Engine requires one.
  if engine.needsStandalone && prog.checker == nil {
    if prog.borrowedChecker {
      return false, errors.New("@ttsc/lint: the loaded Program has no checker")
    }
    if prog.tsProgram != nil {
      prog.checker, _ = shimchecker.NewChecker(prog.tsProgram, nil)
    }
  } else if engine.needsTypeChecker && prog.borrowedChecker && prog.checker == nil {
    return false, errors.New("@ttsc/lint: the loaded Program has no checker")
  }

  // Lazily compute the Program's affected file set only when a sibling
  // actually enables type-scoped rules (AST-only siblings pay zero graph cost).
  affected := allFilesAffected()
  if engine.hasTypeScopedRules && prog.affectedFn != nil {
    affected = prog.affectedFiles()
  }

  physicalConfig := prog.resolvePhysicalPath(l.config)
  var results *projectResults
  if l.state != nil {
    results = &l.state.projectResults
  }
  evaluation := prog.projectEvaluation(normalizeProjectIdentity(publicrule.ProjectIdentity{
    InvocationCwd:       siblingDir,
    LogicalConfigPath:   l.config,
    LogicalProjectRoot:  siblingDir,
    PhysicalConfigPath:  physicalConfig,
    PhysicalProjectRoot: filepath.Dir(physicalConfig),
  }, siblingDir, l.config), l.files, results)

  // Whole-sibling O(1) fast path when the sibling is completely unaffected.
  standing := func() bool { return engine.standingProjectResults(evaluation) }
  if l.state != nil && l.state.canReuseWholeSibling(engine, l.files, affected, prog.importTargetVersion(), standing) {
    l.state.wholeHits.Add(1)
    l.findings = l.state.cachedFindings
    l.unknown = l.state.cachedUnknown
    return false, nil
  }

  l.run = &packageRun{
    engine:           engine,
    files:            l.files,
    evaluation:       evaluation,
    currentDirectory: siblingDir,
    affected:         affected,
  }
  if l.state != nil {
    l.state.fileCache.prepare(engine, siblingDir)
    l.run.cache = &l.state.fileCache
  }
  return false, nil
}

// finish takes over the findings of the package's run and keeps them for the
// next cycle when they depend on its files alone.
func (l *siblingLint) finish(targets uint64) {
  if l.run == nil {
    return
  }
  engine := l.run.engine
  l.findings, l.unknown = l.run.findings, engine.UnknownRules()
  if l.state == nil {
    return
  }
  if engine.hasUncacheableRules || !l.state.projectResults.keeps(engine) || l.run.unwatched || hasEngineFailure(l.findings) {
    l.state.clearWholeCache()
    return
  }
  l.state.cachedEngine = engine
  l.state.cachedFiles = slices.Clone(l.files)
  l.state.cachedFindings = slices.Clone(l.findings)
  l.state.cachedUnknown = slices.Clone(l.unknown)
  l.state.cachedValid = true
  l.state.cachedTargets = targets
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
    if dep.Kind == configDependencyOptionalFile {
      switch {
      case dep.Digest == missingOptionalWorkspaceDigest:
        consulted.record(dep.Path, "missing", false)
        continue
      case dep.Digest == observedDirectoryDigest:
        consulted.record(dep.Path, "directory", false)
        continue
      }
    } else if dep.Kind != configDependencyFile {
      continue
    }
    if len(dep.Digest) == 64 {
      // Bind the digest to the target consumed by the config loader, even
      // if a directory link moved before the watch response was assembled.
      physical := ""
      if dep.IdentityStable && dep.Realpath != nil && filepath.IsAbs(*dep.Realpath) {
        physical = filepath.Clean(*dep.Realpath)
      }
      consulted.recordWithPhysical(dep.Path, "sha256:"+dep.Digest, true, physical)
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
//
// Siblings often extend one base, so completed keeps what every config declared.
func resolveSiblingLintPlugin(
  siblingConfig string,
  consulted *consultedWorkspaceInputs,
  completed map[string]tsconfigPluginsResult,
) (*PluginEntry, bool, error) {
  resolved, err := readTsconfigPlugins(
    siblingConfig,
    consulted,
    make(map[string]struct{}),
    completed,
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

type siblingPackageManifest struct {
  Dependencies         map[string]any `json:"dependencies" yaml:"dependencies"`
  DevDependencies      map[string]any `json:"devDependencies" yaml:"devDependencies"`
  OptionalDependencies map[string]any `json:"optionalDependencies" yaml:"optionalDependencies"`
  PeerDependencies     map[string]any `json:"peerDependencies" yaml:"peerDependencies"`
}

func (m siblingPackageManifest) declaresLint() bool {
  for _, deps := range []map[string]any{
    m.Dependencies,
    m.DevDependencies,
    m.OptionalDependencies,
    m.PeerDependencies,
  } {
    if _, ok := deps["@ttsc/lint"]; ok {
      return true
    }
  }
  return false
}

func packageManifestDeclaresLint(pkgDir string, consulted *consultedWorkspaceInputs) (bool, error) {
  dir := filepath.Clean(pkgDir)
  for _, candidate := range []struct {
    name      string
    unmarshal func([]byte, any) error
  }{
    {name: "package.json", unmarshal: packagemanifest.Unmarshal},
    {name: "package.yaml", unmarshal: yaml.Unmarshal},
  } {
    manifestPath := filepath.Join(dir, candidate.name)
    info, err := consulted.Stat(manifestPath)
    if err != nil || !info.Mode().IsRegular() {
      continue
    }
    data, readErr := consulted.ReadFile(manifestPath)
    if readErr != nil {
      return false, fmt.Errorf("@ttsc/lint: read %s: %w", manifestPath, readErr)
    }
    var manifest siblingPackageManifest
    if err := candidate.unmarshal(data, &manifest); err != nil {
      return false, fmt.Errorf("@ttsc/lint: parse %s: %w", manifestPath, err)
    }
    return manifest.declaresLint(), nil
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
  raw, diags := tsoptions.ParseConfigFileTextToJson(shimtspath.RootedFilePath(norm), shimtspath.PathKey(norm), string(packagemanifest.Text(data)))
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

func resolveExistingJSONFile(base string, consulted *consultedWorkspaceInputs) (string, bool) {
  cleaned := filepath.Clean(base)
  candidates := []string{cleaned}
  if !strings.HasSuffix(strings.ToLower(cleaned), ".json") {
    candidates = append(candidates, cleaned+".json")
  }
  for _, candidate := range candidates {
    if info, err := consulted.Stat(candidate); err == nil && info.Mode().IsRegular() {
      return candidate, true
    }
  }
  return "", false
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
    return resolveExistingJSONFile(location, consulted)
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
            if resolved, ok := resolveExistingJSONFile(filepath.Join(pkgDir, filepath.FromSlash(manifest.Tsconfig)), consulted); ok {
              return resolved, true
            }
          }
        }
      }
      candidate := filepath.Join(pkgDir, "tsconfig.json")
      if info, err := consulted.Stat(candidate); err == nil && info.Mode().IsRegular() {
        return candidate, true
      }
    } else if resolved, ok := resolveExistingJSONFile(filepath.Join(pkgDir, filepath.FromSlash(subpath)), consulted); ok {
      return resolved, true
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
