package linthost

import (
  "encoding/json"
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestAFailedConfigNamesTheFilesThatRepairIt verifies that the inputs of a
// failed evaluation reach the snapshot a watch waits on (samchon/ttsc#3898).
//
// The host dropped them, so a watch knew the path of the config alone. A user
// who repaired a file that the config imports got no new run.
//
//  1. Answer the evaluation of a script config with a reason and with the inputs
//     read until then: the config, a module, a folder and a file of a package.
//  2. Require the two files and the folder's names, but not the package, in the
//     recovery snapshot, and all four among the observations of the failure.
//  3. Ask again, and through a JSON config that extends the script. Require one
//     process for each question, since no failure is kept.
//  4. Answer with a value and require the rules, and then no further process.
//
// @evidence contracts/testing.md#behavioral-verification The production loader runs from the config path to the error, and the snapshot is the one that project-inputs prints for that error.
// @evidence contracts/testing.md#independent-expectations The supplied process authors every input and its scope, so the watched files are known without asking the host.
// @evidence contracts/testing.md#distinguishing-cases A watched file, a folder with one name and an installed file are told apart. A failure asked twice contrasts with a success asked twice, and a config with one that extends it.
// @evidence contracts/testing.md#execution-ownership The process is a supplied function and none starts. The config memory and its disk folder belong to the test.
func TestAFailedConfigNamesTheFilesThatRepairIt(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  root := pathidentity.Real(t.TempDir())
  config, rules := filepath.Join(root, "lint.config.cjs"), filepath.Join(root, "rules.cjs")
  installed := filepath.Join(root, "node_modules", "demo", "index.js")
  extending := filepath.Join(root, "extending.json")
  writeFile(t, config, "module.exports = require(\"./rules.cjs\");\n")
  writeFile(t, rules, "throw new Error(\"not ready\");\n")
  writeFile(t, installed, "")
  writeFile(t, extending, `{"extends":"./lint.config.cjs"}`)

  record := func(path, kind, scope string) configDependencyFingerprint {
    dependency := configDependencyFingerprint{
      Path: path, IdentityStable: true, Kind: kind, Realpath: &path, Scope: scope,
    }
    if kind == configDependencyDir {
      dependency.Entries = map[string]string{"rules.cjs": configEntryDigest(rules)}
    }
    digest, err := configDependencyDigest(dependency)
    if err != nil {
      t.Fatal(err)
    }
    dependency.Digest = digest
    return dependency
  }
  answer := map[string]any{"__ttscLoaderError": "not ready"}
  var failure error = errors.New("exit status 1")
  processes := 0
  temporary := t.TempDir()
  evaluations := newConfigEvaluations(
    func() []string { return []string{temporary} },
    func(cmd *exec.Cmd) error {
      processes++
      answer["dependencies"] = []configDependencyFingerprint{
        record(config, configDependencyFile, configDependencyWatch),
        record(rules, configDependencyFile, configDependencyWatch),
        record(root, configDependencyDir, configDependencyWatch),
        record(installed, configDependencyFile, configDependencyCache),
      }
      body, err := json.Marshal(answer)
      if err != nil {
        t.Fatal(err)
      }
      if err := os.WriteFile(cmd.Args[4], body, 0o600); err != nil {
        t.Fatal(err)
      }
      return failure
    },
  )
  load := func(location string) (RuleResolver, error) {
    return loadConfigResolver(location, root, &configProofs{kept: evaluations}, nil)
  }
  for index, asked := range []struct {
    location string
    watched  []string
    observed int
  }{
    {config, []string{config, rules}, 4},
    {config, []string{config, rules}, 4},
    {extending, []string{extending, config, rules}, 5},
  } {
    _, err := load(asked.location)
    var failed *configLoadError
    if !errors.As(err, &failed) || !strings.HasSuffix(err.Error(), ": not ready") {
      t.Fatalf("load %d of %s returned %v", index, asked.location, err)
    }
    want := make([]string, len(asked.watched))
    for i, file := range asked.watched {
      want[i] = filepath.ToSlash(file)
    }
    slices.Sort(want)
    snapshot := configInputs(failed.inputs, root).recovery()
    if !slices.Equal(snapshot.ReloadFiles, want) {
      t.Errorf("load %d waits for %q, want %q", index, snapshot.ReloadFiles, want)
    }
    folder := filepath.ToSlash(root)
    if !slices.Equal(snapshot.ReloadDirectories, []string{folder}) || !slices.Equal(snapshot.ReloadDirectoryEntries[folder], []string{"rules.cjs"}) {
      t.Errorf("load %d waits in %q for %v", index, snapshot.ReloadDirectories, snapshot.ReloadDirectoryEntries)
    }
    if len(failed.observed) != asked.observed {
      t.Errorf("load %d observed %+v, want %d inputs", index, failed.observed, asked.observed)
    }
    if processes != index+1 {
      t.Errorf("load %d ran %d processes, so a failure was kept", index, processes)
    }
  }

  writeFile(t, rules, "module.exports = {};\n")
  answer, failure = map[string]any{
    "environment": map[string]any{"reads": []string{}},
    "value":       map[string]any{"rules": map[string]any{"no-var": "error"}},
  }, nil
  processes = 0
  for range 2 {
    resolver, err := load(config)
    if err != nil {
      t.Fatal(err)
    }
    if got := resolver.EnabledRuleConfig()["no-var"]; got != SeverityError {
      t.Errorf("the repaired config gives no-var %v", got)
    }
  }
  if processes != 1 {
    t.Errorf("the repaired config ran %d processes, want 1", processes)
  }
}
