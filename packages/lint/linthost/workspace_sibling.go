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
  "github.com/microsoft/typescript-go/shim/tsoptions"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
  "go.yaml.in/yaml/v3"
)

// Only links include a target after the zero byte in an entry digest.
// Ordinary kinds can be published without asking the disk again (#3390).
var workspaceEntryKinds = func() map[string]string {
  kinds := map[string]string{}
  for _, kind := range []string{"file", "directory", "other", "missing"} {
    sum := sha256.Sum256([]byte(kind + "\x00"))
    kinds[hex.EncodeToString(sum[:])] = kind
  }
  return kinds
}()

func (s *siblingLintState) canReuseWholeSibling(
  engine *Engine,
  files []*shimast.SourceFile,
  affected affectedFileSet,
  targets uint64,
  links *pathLinks,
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
  if moved := links.movedSince(s.cachedLinks, engine.config); moved != nil &&
    slices.ContainsFunc(files, func(file *shimast.SourceFile) bool { return moved(string(file.FileName())) }) {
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
  proofs *configProofs,
) (RuleResolver, uint64, error) {
  siblingDir := filepath.Dir(siblingConfig)
  if s == nil {
    rules, err := loadRulesForEntry(entry, siblingDir, siblingConfig, false, stat, proofs)
    return rules, 0, err
  }
  return s.rules.acquireEntry(entry, siblingDir, siblingConfig, false, stat, proofs)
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
  // A replacement may delegate before any local rule prepares its cache.
  // Retire the old engine's results now, including its import readers (#3300).
  s.resetEngine()
  s.engineBuilds++
  if generation != 0 {
    s.engine = engine
    s.engineGeneration = generation
    s.engineSerial = serial
    s.engineCwd = siblingDir
  }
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
  // links are the ones this cycle's result stands under. Only a state needs them.
  links *pathLinks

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
    entry, unread, err := resolveSiblingLintPlugin(config, consulted, tsconfigCache)
    if unread != nil {
      prog.warnUnread(config, entry != nil, unread)
    }
    if entry == nil {
      // Leave the state for finishLintCycle to release with the other
      // packages that no longer own their cached findings (#3300).
      delete(prog.reachedSiblings, config)
      if err != nil {
        entryErr = err
        break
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
    lint.rules, lint.generation, err = lint.state.loadSiblingRules(lint.entry, lint.config, consulted.Stat, &consulted.configs)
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
  if loadErr != nil {
    var failed *configLoadError
    if errors.As(loadErr, &failed) {
      // A missing base has no digest. Other failed reads must still wake
      // the watch, without a later read certifying different bytes (#3464).
      var pathErr *os.PathError
      missing := errors.As(loadErr, &pathErr) && absentInput(pathErr)
      for _, name := range failed.inputs.paths {
        observation := "unavailable"
        if missing && filepath.Clean(pathErr.Path) == filepath.Clean(name) {
          observation = "missing"
        }
        consulted.record(name, observation, false)
      }
      recordConfigWorkspaceDependencies(consulted, failed.observed)
    }
  }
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
  // Invalid rule options still depend on the files that supplied them.
  recordRuleConfigWorkspaceInputs(consulted, l.rules)
  engine, err := l.state.acquireEngine(l.rules, l.generation, siblingDir, serial)
  if err != nil {
    return false, err
  }

  // Only a prepared policy may contribute persistent cache proofs.
  prog.appendRuleConfigInputs(l.rules, &consulted.configs)

  // Only delegate if this sibling requires a Go contributor not compiled
  // into the current binary.
  if missingCompiledContributor(l.rules, engine) {
    return true, nil
  }

  // A borrowed Program cannot build the checker its owner left out.
  if engine.needsTypeChecker && prog.borrowedChecker && prog.checker == nil {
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

  // A whole-sibling hit skips file lookup. A borrowed check still needs
  // the import proofs of just these files before taking their findings. A new
  // Program can resolve the same specifier to another file.
  standing := func() bool { return engine.standingProjectResults(evaluation) }
  if l.state != nil {
    l.links = prog.linksFor(engine, l.files)
    if l.state.canReuseWholeSibling(engine, l.files, affected, prog.importTargetVersion(), l.links, standing) &&
      (!engine.hasObservedRules || l.state.fileCache.confirmImports(prog.importTargets, l.files) &&
        l.state.fileCache.confirmModules(programModules{prog.tsProgram}, l.files)) &&
      (!engine.hasTypeScopedRules || l.state.fileCache.confirmPackages(programModules{prog.tsProgram}, l.files)) {
      l.state.wholeHits.Add(1)
      l.state.cachedLinks = l.links
      l.findings = l.state.cachedFindings
      l.unknown = l.state.cachedUnknown
      return false, nil
    }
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
  failed := slices.ContainsFunc(l.findings, func(finding *Finding) bool { return finding.engineFailure })
  if failed || engine.hasUncacheableRules || !l.state.projectResults.keeps(engine) || l.run.unwatched {
    l.state.clearWholeCache()
    return
  }
  l.state.cachedEngine = engine
  l.state.cachedFiles = slices.Clone(l.files)
  l.state.cachedFindings = slices.Clone(l.findings)
  l.state.cachedUnknown = slices.Clone(l.unknown)
  l.state.cachedValid = true
  l.state.cachedTargets = targets
  l.state.cachedLinks = l.links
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

// recordRuleConfigWorkspaceInputs publishes the sibling's watched files
// and the exact names that can change a resolution (#3390).
// An unavailable observation keeps a path watched and requests another
// check if it is accessible when the watch registers (#3377).
//
// A skipped candidate has the missing digest even when it is a directory.
// A recorded real path calls for a kind check. A replacement file cannot
// supply bytes for the lookup that skipped it. Only ordinary file digests
// certify raw bytes. Siblings share kind and link queries for this check
// without rereading file contents or listing directories.
func recordRuleConfigWorkspaceInputs(consulted *consultedWorkspaceInputs, resolver RuleResolver) {
  if consulted == nil || resolver == nil {
    return
  }
  recordConfigWorkspaceDependencies(consulted, ruleConfigState(resolver).dependencies)
}

func recordConfigWorkspaceDependencies(consulted *consultedWorkspaceInputs, dependencies []configDependencyFingerprint) {
  recordEntry := func(name, digest string, stable bool) {
    observation := "unavailable"
    if stable && digest != "" {
      if kind, ok := workspaceEntryKinds[digest]; ok {
        observation = kind
      } else {
        // Confirm the link text after resolving it. A move between those
        // steps must not certify the replacement as the original target.
        physical := consulted.configs.realpath(name)
        if consulted.configs.ask("workspace link", name, configEntryDigest) == digest {
          observation = "missing"
          if physical != nil {
            observation = "realpath:" + *physical
          }
        }
      }
    }
    consulted.record(name, observation, false)
  }
  for _, dep := range dependencies {
    if dep.Scope == configDependencyCache {
      continue
    }
    if dep.Kind == configDependencyDir {
      for name, digest := range dep.Entries {
        recordEntry(filepath.Join(dep.Path, name), digest, dep.IdentityStable)
      }
      continue
    }
    if dep.Kind == configDependencyEntry {
      recordEntry(dep.Path, dep.Digest, dep.IdentityStable)
      continue
    }
    if dep.Kind == configDependencyOptionalFile {
      observation := "unavailable"
      if workspaceEntryKinds[dep.Digest] == "missing" {
        observation = "missing"
        if dep.Realpath != nil {
          observation = consulted.configs.ask("optional workspace kind", dep.Path, func(name string) string {
            info, err := os.Stat(name)
            switch {
            case err != nil || info.Mode().IsRegular():
              return "unavailable"
            case info.IsDir():
              return "directory"
            default:
              return "other"
            }
          })
        }
      }
      consulted.record(dep.Path, observation, false)
      continue
    }
    if dep.Kind != configDependencyFile {
      continue
    }
    if dep.Digest == "" {
      consulted.record(dep.Path, "unavailable", false)
      continue
    }
    // Bind the digest to the target consumed by the config loader, even
    // if a directory link moved before the watch response was assembled.
    physical := ""
    if dep.IdentityStable && dep.Realpath != nil && filepath.IsAbs(*dep.Realpath) {
      physical = filepath.Clean(*dep.Realpath)
    }
    consulted.recordWithPhysical(dep.Path, "sha256:"+dep.Digest, true, physical)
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
// The entry is nil for a sibling that does not lint. A file that could not be
// read and could have changed the answer is passed over, and unread names it.
//
// Siblings often extend one base, so completed keeps what every config declared.
func resolveSiblingLintPlugin(
  siblingConfig string,
  consulted *consultedWorkspaceInputs,
  completed map[string]tsconfigPluginsResult,
) (entry *PluginEntry, unread error, err error) {
  resolved, err := readTsconfigPlugins(
    siblingConfig,
    consulted,
    make(map[string]struct{}),
    completed,
  )
  if err != nil {
    return nil, nil, err
  }
  unread = resolved.unread
  for _, item := range resolved.plugins {
    transform, ok := item.config["transform"].(string)
    if !ok || strings.TrimSpace(transform) == "" {
      continue
    }
    lints, failed := isLintPluginTransform(transform, item.baseDir, consulted)
    if !lints {
      if unread == nil {
        unread = failed
      }
      continue
    }
    if enabled, ok := item.config["enabled"].(bool); ok && !enabled {
      return nil, unread, nil
    }
    if err := validateSiblingLintPluginEntry(item.config); err != nil {
      return nil, nil, err
    }
    return &PluginEntry{
      Name:   "@ttsc/lint",
      Stage:  "check",
      Config: item.config,
    }, unread, nil
  }

  // No explicit @ttsc/lint entry in tsconfig.json; check nearest package.json.
  hasLintDep, failed, err := packageManifestDeclaresLint(filepath.Dir(siblingConfig), consulted)
  if err != nil {
    return nil, nil, err
  }
  if unread == nil {
    unread = failed
  }
  if !hasLintDep {
    return nil, unread, nil
  }
  return &PluginEntry{
    Name:   "@ttsc/lint",
    Stage:  "check",
    Config: map[string]any{},
  }, unread, nil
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

// isLintPluginTransform reports whether a transform names @ttsc/lint, by its
// package or by a path into it. Beside a false, unread is the first file that
// could not be read on the way to the answer.
func isLintPluginTransform(transform, baseDir string, consulted *consultedWorkspaceInputs) (lints bool, unread error) {
  normalized := strings.ReplaceAll(strings.TrimSpace(transform), "\\", "/")
  if normalized == "@ttsc/lint" || strings.HasPrefix(normalized, "@ttsc/lint/") {
    return true, nil
  }
  if !filepath.IsAbs(transform) && normalized != "." && normalized != ".." &&
    !strings.HasPrefix(normalized, "./") && !strings.HasPrefix(normalized, "../") {
    return false, nil
  }
  resolved := transform
  if !filepath.IsAbs(resolved) {
    resolved = filepath.Join(baseDir, filepath.FromSlash(normalized))
  }
  resolved = filepath.Clean(resolved)
  start := resolved
  info, err := consulted.Stat(resolved)
  if err != nil || !info.IsDir() {
    start = filepath.Dir(resolved)
  }
  if err != nil && !absentInput(err) {
    unread = fmt.Errorf("read %s: %w", resolved, err)
  }
  for dir := start; ; dir = filepath.Dir(dir) {
    var manifest struct {
      Name string `json:"name"`
    }
    found, err := readSiblingManifest(filepath.Join(dir, "package.json"), packagemanifest.Unmarshal, &manifest, consulted)
    if found && err == nil && manifest.Name == "@ttsc/lint" {
      return true, nil
    }
    if unread == nil {
      unread = err
    }
    if found || dir == filepath.Dir(dir) {
      return false, unread
    }
  }
}

// readSiblingManifest decodes the manifest at path into manifest and reports
// whether a file stands there. An error beside a true means that the file has
// no answer, and beside a false that no one can tell whether it exists.
func readSiblingManifest(path string, unmarshal func([]byte, any) error, manifest any, consulted *consultedWorkspaceInputs) (found bool, err error) {
  info, err := consulted.Stat(path)
  if err != nil && !absentInput(err) {
    return false, fmt.Errorf("read %s: %w", path, err)
  }
  if err != nil || !info.Mode().IsRegular() {
    return false, nil
  }
  data, err := consulted.ReadFile(path)
  if err != nil {
    return true, fmt.Errorf("read %s: %w", path, err)
  }
  if err := unmarshal(data, manifest); err != nil {
    return true, fmt.Errorf("parse %s: %w", path, err)
  }
  return true, nil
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

// packageManifestDeclaresLint reports whether the package in pkgDir depends on
// @ttsc/lint. Beside a false, unread is the first manifest whose existence could
// not be told. A manifest that exists and has no answer is an error.
func packageManifestDeclaresLint(pkgDir string, consulted *consultedWorkspaceInputs) (declares bool, unread error, err error) {
  dir := filepath.Clean(pkgDir)
  for _, candidate := range []struct {
    name      string
    unmarshal func([]byte, any) error
  }{
    {name: "package.json", unmarshal: packagemanifest.Unmarshal},
    {name: "package.yaml", unmarshal: yaml.Unmarshal},
  } {
    var manifest siblingPackageManifest
    found, err := readSiblingManifest(filepath.Join(dir, candidate.name), candidate.unmarshal, &manifest, consulted)
    if found && err != nil {
      return false, nil, fmt.Errorf("@ttsc/lint: %w", err)
    }
    if found && manifest.declaresLint() {
      return true, nil, nil
    }
    if unread == nil {
      unread = err
    }
    if found {
      break
    }
  }
  return false, unread, nil
}

type tsconfigPluginItem struct {
  baseDir string
  config  map[string]any
}

type tsconfigPluginsResult struct {
  pluginsDeclared bool
  plugins         []tsconfigPluginItem
  // unread is a base, or a path on the way to one, that the system refused and
  // that could have declared other plugins.
  unread error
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
  canonical := pathidentity.Location(configPath)
  if _, cycling := active[canonical]; cycling {
    return tsconfigPluginsResult{}, fmt.Errorf("@ttsc/lint: circular tsconfig extends detected: %s", canonical)
  }
  // A link to an active file still closes a cycle. A finished traversal
  // depends on the spelling that anchors its relative bases (#3466).
  if cached, ok := completed[configPath]; ok {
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
    completed[configPath] = result
    return result, nil
  }

  entries, isList := rootObj["extends"].([]any)
  if !isList {
    entries = []any{rootObj["extends"]}
  }
  var base tsconfigPluginsResult
  for _, entry := range entries {
    name, ok := entry.(string)
    if !ok {
      continue
    }
    target, unread := siblingTsconfigBase(configPath, name, consulted)
    if target != "" {
      inherited, err := readTsconfigPlugins(target, consulted, active, completed)
      if err != nil {
        return tsconfigPluginsResult{}, err
      }
      // A later list replaces an earlier one, and with it whatever an unread
      // base before it could have declared.
      if inherited.pluginsDeclared {
        base = inherited
      } else if base.unread == nil {
        base.unread = inherited.unread
      }
    }
    // A path refused on the way to target would have been taken instead of it.
    if base.unread == nil {
      base.unread = unread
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
  completed[configPath] = result
  return result, nil
}

// siblingTsconfigBase returns the existing file that one entry of an extends
// value names, or "" without one. TypeScript-Go's own config parser selects it,
// and hands it to the extended config cache instead of reading it.
//
// The parser gets no config name. With one, it would answer a config that
// extends itself without asking the cache, and hide the cycle. The empty files
// list keeps it from listing a directory.
//
// The parser takes a path that the system refuses for a missing one, and unread
// is the first such path. It gets one entry at a time, because it resolves a
// whole list before it asks for a base, and a refusal would lose its place.
func siblingTsconfigBase(configPath string, entry string, consulted *consultedWorkspaceInputs) (file string, unread error) {
  base := &siblingBaseCollector{}
  disk := &consultedWorkspaceFS{FS: osvfs.FS(), consulted: consulted}
  tsoptions.ParseJsonConfigFileContent(
    map[string]any{"extends": []any{entry}, "files": []any{}},
    tsoptions.NewDefaultParseConfigHost(disk),
    shimtspath.RootedFilePath(shimtspath.NormalizePath(configPath)).Directory(),
    nil, "", nil, base,
  )
  return base.file, disk.unread
}

// siblingBaseCollector keeps the base the compiler resolved and gives it an
// empty config for it.
type siblingBaseCollector struct {
  file string
}

func (c *siblingBaseCollector) GetExtendedConfig(file shimtspath.RootedFilePath, _ shimtspath.PathKey, _ []shimtspath.PathKey, fs vfs.FS) *tsoptions.ExtendedConfigCacheEntry {
  // A path that ends in .json is resolved without a look at the disk.
  if fs.FileExists(file) {
    c.file = filepath.FromSlash(string(file))
  }
  return &tsoptions.ExtendedConfigCacheEntry{}
}

// consultedWorkspaceFS answers the compiler's config lookup and records every
// path it asks for. Its answers have no room for a refusal, so unread keeps the
// first one.
type consultedWorkspaceFS struct {
  vfs.FS
  consulted *consultedWorkspaceInputs
  unread    error
}

func (f *consultedWorkspaceFS) FileExists(file shimtspath.RootedFilePath) bool {
  name := filepath.FromSlash(string(file))
  info, err := f.consulted.Stat(name)
  f.note(name, err)
  return err == nil && info.Mode().IsRegular()
}

func (f *consultedWorkspaceFS) DirectoryExists(directory shimtspath.RootedDirectoryPath) bool {
  name := filepath.FromSlash(string(directory))
  info, err := f.consulted.Stat(name)
  f.note(name, err)
  return err == nil && info.IsDir()
}

func (f *consultedWorkspaceFS) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  name := filepath.FromSlash(string(file))
  data, err := f.consulted.ReadFile(name)
  f.note(name, err)
  if err != nil {
    return "", false
  }
  return vfs.DecodeBytes(string(data))
}

func (f *consultedWorkspaceFS) note(name string, err error) {
  if f.unread == nil && err != nil && !absentInput(err) {
    f.unread = fmt.Errorf("read %s: %w", name, err)
  }
}

// Realpath keeps the asked path. The base is then read through its link, and
// the read records both the link and its target.
func (f *consultedWorkspaceFS) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  return path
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
