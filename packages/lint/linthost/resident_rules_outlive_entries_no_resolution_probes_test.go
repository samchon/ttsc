package linthost

import (
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestResidentRulesOutliveEntriesNoResolutionProbes verifies a resident rule
// set is loaded again only for an entry that can change which config or module
// is selected (samchon/ttsc#2146).
//
// Every directory a config resolved through counted whole, so a log file beside
// the config evaluated it again, published a reload and cost the resident
// Program. An evaluation now names what a resolver probes in each directory.
//
//  1. Load a discovered typed config above the project, whose supplied
//     evaluation reads one module and names what it probed for it.
//  2. Create and delete files nobody probes: no load follows, and no published
//     reload directory counts them.
//  3. Move each selection: a nearer config, an entry that precedes the module
//     and a deleted module that reveals another. Each is loaded once and
//     decides, and undoing it restores the first answer.
//  4. Rewrite the module without changing the rules: it is loaded, and the
//     generation that stored findings belong to stays.
//
// @evidence contracts/testing.md#behavioral-verification The resident memo loads through the evaluation cache; the severity it resolves and its load count are observed after each file system change.
// @evidence contracts/testing.md#independent-expectations The nearest-config rule and the authored probe order decide which file supplies each severity.
// @evidence contracts/testing.md#distinguishing-cases An unprobed entry and one that wins share each directory. Creation, deletion and rewriting are separate, and an equal evaluation is told from a different one by its generation.
// @evidence contracts/testing.md#execution-ownership A supplied evaluation answers in the test process. Which names a real evaluation records belongs to test_lint_config_evaluation_records_what_a_resolution_reads.
func TestResidentRulesOutliveEntriesNoResolutionProbes(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  root := realProjectPath(t.TempDir())
  workspace := filepath.Join(root, "workspace")
  app, shared := filepath.Join(workspace, "app"), filepath.Join(workspace, "shared")
  config, level := filepath.Join(workspace, "lint.config.ts"), filepath.Join(workspace, "level.js")
  const text = "export default authored;\n"
  writeFile(t, config, text)
  writeFile(t, level, "warning")
  writeFile(t, filepath.Join(workspace, "level.json"), "error")
  writeFile(t, filepath.Join(shared, "index.js"), "")
  writeFile(t, filepath.Join(app, "tsconfig.json"), "{}\n")
  record := configCacheKey("config-graph\x00"+app, config, []byte(text))
  t.Cleanup(func() {
    configEvalCacheMu.Lock()
    delete(configEvalCache, record)
    configEvalCacheMu.Unlock()
    if directory := configCacheDir(config); directory != "" {
      _ = os.Remove(filepath.Join(directory, record+".json"))
    }
  })

  // evaluate selects the module as a resolver would and records the names it
  // probed for it.
  evaluate := func(string) (evaluatedConfigFile, error) {
    var evaluated evaluatedConfigFile
    depend := func(kind, location string, names ...string) error {
      dependency := configDependencyFingerprint{
        Path:           location,
        IdentityStable: true,
        Kind:           kind,
        Realpath:       configDependencyRealpath(location),
        Scope:          configDependencyWatch,
      }
      digest, err := configDependencyDigest(dependency)
      dependency.Digest = digest
      for _, name := range names {
        if dependency.Entries == nil {
          dependency.Entries = map[string]string{}
        }
        dependency.Entries[name] = configEntryDigest(filepath.Join(location, name))
      }
      evaluated.dependencyDigests = append(evaluated.dependencyDigests, dependency)
      return err
    }
    probes := []string{"level", "level.js", "level.json"}
    var severity []byte
    for _, name := range probes {
      selected := filepath.Join(workspace, name)
      body, err := os.ReadFile(selected)
      if err != nil {
        continue
      }
      severity = body
      if err := depend(configDependencyFile, selected); err != nil {
        return evaluatedConfigFile{}, err
      }
      break
    }
    for _, err := range []error{
      depend(configDependencyFile, config),
      depend(configDependencyDir, workspace, probes...),
      depend(configDependencyDir, shared, "index.js", "package.json"),
    } {
      if err != nil {
        return evaluatedConfigFile{}, err
      }
    }
    evaluated.value = map[string]any{"rules": map[string]any{"no-var": strings.TrimSpace(string(severity))}}
    evaluated.dependencies, evaluated.dependencyDirectories, evaluated.dependencyEntries = configWatchInputs(evaluated.dependencyDigests)
    evaluated.dependenciesTracked = true
    return evaluated, nil
  }

  cache := &residentRuleCache{}
  var resolver RuleResolver
  // load answers from the memo and reports the loads and the generation. The
  // evaluation cache is brought up to date first, so the memo finds a valid
  // evaluation there and starts no process for one.
  load := func(what string) (int, uint64) {
    t.Helper()
    if _, err := loadCachedConfigEvaluationForRoot(config, app, evaluate); err != nil {
      t.Fatalf("%s: %v", what, err)
    }
    before := cache.loads
    loaded, generation, err := cache.acquireEntry(&PluginEntry{Name: "@ttsc/lint"}, app, "tsconfig.json", false, os.Stat)
    if err != nil {
      t.Fatalf("%s: %v", what, err)
    }
    resolver = loaded
    return cache.loads - before, generation
  }
  severity := func() Severity {
    return resolver.ResolveRules(filepath.Join(app, "main.ts")).Rules["no-var"]
  }
  if _, generation := load("first load"); generation == 0 || severity() != SeverityWarn {
    t.Fatalf("the first load has generation %d and severity %v", generation, severity())
  }
  _, generation := load("settled")

  for _, unrelated := range []string{
    filepath.Join(workspace, "debug.log"),
    filepath.Join(workspace, "scratch.ts"),
    filepath.Join(shared, "notes.js"),
    filepath.Join(app, "debug.log"),
  } {
    writeFile(t, unrelated, "\n")
    if loads, now := load(unrelated); loads != 0 || now != generation {
      t.Errorf("creating %s loaded the config %d times", unrelated, loads)
    }
    // What other processes verify describes the directory as it is now.
    for _, dependency := range currentConfigDirectories(ruleConfigState(resolver).dependencies) {
      digest, err := configDependencyDigest(dependency)
      if err != nil || !dependency.IdentityStable || digest != dependency.Digest {
        t.Errorf("after creating %s, %s %s is published with a stale digest (%v)", unrelated, dependency.Kind, dependency.Path, err)
      }
    }
    if err := os.Remove(unrelated); err != nil {
      t.Fatal(err)
    }
    if loads, now := load(unrelated); loads != 0 || now != generation {
      t.Errorf("deleting %s loaded the config %d times", unrelated, loads)
    }
  }

  snapshot, err := collectProjectInputs(resolver, publicrule.ProjectIdentity{PhysicalProjectRoot: app})
  if err != nil {
    t.Fatal(err)
  }
  for directory, names := range map[string][]string{
    app:       {"lint.config.json", "ttsc-lint.config.cts"},
    workspace: {"lint.config.json", "level", "level.js", "level.json"},
    shared:    {"index.js", "package.json"},
  } {
    key := filepath.ToSlash(directory)
    if !slices.Contains(snapshot.ReloadDirectories, key) {
      t.Errorf("%s is no reload directory: %v", key, snapshot.ReloadDirectories)
    }
    counted := snapshot.ReloadDirectoryEntries[key]
    for _, name := range names {
      if !slices.Contains(counted, name) {
        t.Errorf("%s does not count %s: %v", key, name, counted)
      }
    }
    for _, name := range []string{"debug.log", "scratch.ts", "notes.js"} {
      if counted == nil || slices.Contains(counted, name) {
        t.Errorf("%s counts %s: %v", key, name, counted)
      }
    }
  }

  // moved requires exactly one load, the severity the new selection has, and
  // the first answer again once the change is undone.
  moved := func(what string, want Severity, change, undo func()) {
    t.Helper()
    change()
    if loads, _ := load(what); loads != 1 || severity() != want {
      t.Errorf("%s: %d loads and no-var is %v, want one load and %v", what, loads, severity(), want)
    }
    undo()
    if loads, _ := load(what); loads != 1 || severity() != SeverityWarn {
      t.Errorf("undoing %s: %d loads and no-var is %v", what, loads, severity())
    }
  }
  create := func(location, text string) func() {
    return func() { writeFile(t, location, text) }
  }
  remove := func(location string) func() {
    return func() {
      if err := os.Remove(location); err != nil {
        t.Fatal(err)
      }
    }
  }
  nearer, exact := filepath.Join(app, "lint.config.json"), filepath.Join(workspace, "level")
  moved("a nearer config", SeverityOff, create(nearer, `{"rules":{"no-var":"off"}}`), remove(nearer))
  moved("an entry that precedes the module", SeverityError, create(exact, "error"), remove(exact))
  moved("a deleted module that reveals another", SeverityError, remove(level), create(level, "warning"))

  _, generation = load("settled again")
  writeFile(t, level, "warning\n")
  if loads, now := load("an equal evaluation"); loads != 1 || now != generation {
    t.Errorf("an equal evaluation did %d loads and moved the generation from %d to %d", loads, generation, now)
  }
  writeFile(t, level, "off")
  if loads, now := load("a different evaluation"); loads != 1 || now == generation {
    t.Errorf("a different evaluation did %d loads and kept the generation", loads)
  }
}
