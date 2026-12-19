package linthost

import (
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestResidentRulesOutliveEntriesNoResolutionProbes verifies a resident rule
// set is evaluated again only for an entry that can change which config or
// module is selected (samchon/ttsc#2146).
//
// Every directory a config resolved through counted whole, so a log file beside
// the config evaluated it again, published a reload and cost the resident
// Program. The loaders now name what a resolver probes in each directory.
//
//  1. Load a discovered executable config above the project, which requires an
//     extensionless sibling, a directory and an installed package.
//  2. Create and delete a log file, a scratch module and an unrelated package:
//     no load follows, and no published reload directory counts them.
//  3. Move each selection: a nearer config, an extension that precedes the
//     resolved one, a nearer installation, a changed manifest entry and a
//     deleted module that reveals another. Each is loaded once and decides.
//  4. Rewrite a module without changing the rules: it is loaded, and the
//     generation that stored findings belong to stays.
//
// @evidence contracts/testing.md#behavioral-verification The resident memo loads real config graphs through both production loaders; the severity it resolves and its load count are observed after each file system change.
// @evidence contracts/testing.md#independent-expectations Node's documented CommonJS lookup order and the nearest-config rule decide which authored module supplies each severity.
// @evidence contracts/testing.md#distinguishing-cases An entry nobody probes and one that wins share each directory: the config's own, the required directory's and node_modules. Creation, deletion and rewriting are separate, and an equal evaluation is told from a different one by its generation.
// @evidence contracts/testing.md#execution-ownership Each loader runs under the Node the test was started by, the TypeScript one through a launcher set by t.Setenv, on its own temporary tree.
func TestResidentRulesOutliveEntriesNoResolutionProbes(t *testing.T) {
  if os.Getenv("TTSC_NODE_BINARY") == "" {
    if _, err := exec.LookPath("node"); err != nil {
      t.Fatalf("the config loaders need Node: %v", err)
    }
  }
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  for _, name := range []string{"lint.config.cjs", "lint.config.ts"} {
    t.Run(name, func(t *testing.T) {
      root, err := filepath.EvalSymlinks(t.TempDir())
      if err != nil {
        t.Fatal(err)
      }
      at := func(names ...string) string {
        return filepath.Join(append([]string{root}, names...)...)
      }
      if filepath.Ext(name) == ".ts" {
        writeFile(t, at("fake-ttsx.mjs"), "import { pathToFileURL } from \"node:url\";\nawait import(pathToFileURL(process.argv.at(-1)).href);\n")
        t.Setenv("TTSC_TTSX_BINARY", at("fake-ttsx.mjs"))
      }
      module := func(severity string) string {
        return "module.exports = \"" + severity + "\";\n"
      }
      app := at("workspace", "app")
      writeFile(t, at("node_modules", "dep", "package.json"), `{"name":"dep","main":"first.js"}`)
      writeFile(t, at("node_modules", "dep", "first.js"), module("warning"))
      writeFile(t, at("node_modules", "dep", "second.js"), module("off"))
      writeFile(t, at("workspace", "package.json"), "{}\n")
      writeFile(t, at("workspace", "level.js"), module("warning"))
      writeFile(t, at("workspace", "level.json"), "\"error\"\n")
      writeFile(t, at("workspace", "shared", "index.js"), module("warning"))
      writeFile(t, at("workspace", name), "module.exports = { rules: { \"no-var\": require(\"./level\"), \"no-empty\": require(\"dep\"), eqeqeq: require(\"./shared\") } };\n")
      writeFile(t, filepath.Join(app, "tsconfig.json"), "{}\n")

      cache := &residentRuleCache{}
      var resolver RuleResolver
      // load answers from the memo and reports the loads and the generation.
      load := func(what string) (int, uint64) {
        t.Helper()
        before := cache.loads
        loaded, generation, err := cache.acquireEntry(&PluginEntry{Name: "@ttsc/lint"}, app, "tsconfig.json", false, os.Stat)
        if err != nil {
          t.Fatalf("%s: %v", what, err)
        }
        resolver = loaded
        return cache.loads - before, generation
      }
      severity := func(rule string) Severity {
        return resolver.ResolveRules(filepath.Join(app, "main.ts")).Rules[rule]
      }
      _, generation := load("first load")
      if generation == 0 {
        t.Fatal("the first load recorded no proof, so nothing below could reuse it")
      }
      for _, rule := range []string{"no-var", "no-empty", "eqeqeq"} {
        if got := severity(rule); got != SeverityWarn {
          t.Fatalf("%s starts as %v, want warning", rule, got)
        }
      }

      for _, unrelated := range []string{
        at("workspace", "debug.log"),
        at("workspace", "scratch.ts"),
        at("workspace", "shared", "notes.js"),
        filepath.Join(app, "debug.log"),
        at("node_modules", "unrelated", "index.js"),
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
        removed := unrelated
        if filepath.Base(unrelated) == "index.js" {
          removed = filepath.Dir(unrelated)
        }
        if err := os.RemoveAll(removed); err != nil {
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
        app:                       {"lint.config.json", "ttsc-lint.config.cts"},
        at("workspace"):           {"lint.config.json", "level", "level.js", "level.ts", "shared.js", "node_modules"},
        at("workspace", "shared"): {"index.js", "index.ts", "package.json"},
        at("node_modules"):        {"dep"},
      } {
        key := filepath.ToSlash(realProjectPath(directory))
        if !slices.Contains(snapshot.ReloadDirectories, key) {
          t.Errorf("%s is no reload directory: %v", key, snapshot.ReloadDirectories)
        }
        counted := snapshot.ReloadDirectoryEntries[key]
        for _, name := range names {
          if !slices.Contains(counted, name) {
            t.Errorf("%s does not count %s: %v", key, name, counted)
          }
        }
        for _, name := range []string{"debug.log", "scratch.ts", "unrelated"} {
          if counted == nil || slices.Contains(counted, name) {
            t.Errorf("%s counts %s: %v", key, name, counted)
          }
        }
      }

      // moved requires exactly one load, the severity the new selection has, and
      // the first answer again once the change is undone.
      moved := func(what, rule string, want Severity, change, undo func()) {
        t.Helper()
        change()
        if loads, _ := load(what); loads != 1 || severity(rule) != want {
          t.Errorf("%s: %d loads and %s is %v, want one load and %v", what, loads, rule, severity(rule), want)
        }
        undo()
        if loads, _ := load(what); loads != 1 || severity(rule) != SeverityWarn {
          t.Errorf("undoing %s: %d loads and %s is %v", what, loads, rule, severity(rule))
        }
      }
      create := func(location, text string) func() {
        return func() { writeFile(t, location, text) }
      }
      remove := func(location string) func() {
        return func() {
          if err := os.RemoveAll(location); err != nil {
            t.Fatal(err)
          }
        }
      }
      nearer := filepath.Join(app, "lint.config.json")
      moved("a nearer config", "no-var", SeverityOff, create(nearer, `{"rules":{"no-var":"off"}}`), remove(nearer))
      exact := at("workspace", "level")
      moved("a file that precedes the extension", "no-var", SeverityError, create(exact, module("error")), remove(exact))
      file := at("workspace", "shared.js")
      moved("a file that precedes the directory", "eqeqeq", SeverityError, create(file, module("error")), remove(file))
      installed := at("workspace", "node_modules")
      moved("a nearer installation", "no-empty", SeverityError, create(filepath.Join(installed, "dep", "index.js"), module("error")), remove(installed))
      manifest := at("node_modules", "dep", "package.json")
      moved("a changed manifest entry", "no-empty", SeverityOff, create(manifest, `{"name":"dep","main":"second.js"}`), create(manifest, `{"name":"dep","main":"first.js"}`))
      level := at("workspace", "level.js")
      moved("a deleted module that reveals another", "no-var", SeverityError, remove(level), create(level, module("warning")))

      _, generation = load("settled")
      writeFile(t, level, "// The same severity.\n"+module("warning"))
      if loads, now := load("an equal evaluation"); loads != 1 || now != generation {
        t.Errorf("an equal evaluation did %d loads and moved the generation from %d to %d", loads, generation, now)
      }
      writeFile(t, level, module("off"))
      if loads, now := load("a different evaluation"); loads != 1 || now == generation {
        t.Errorf("a different evaluation did %d loads and kept the generation", loads)
      }
    })
  }
}
