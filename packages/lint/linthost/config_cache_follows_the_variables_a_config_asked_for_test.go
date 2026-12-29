package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "path/filepath"
  "testing"
)

// TestConfigCacheFollowsTheVariablesAConfigAskedFor verifies that a stored
// evaluation answers while the variables it asked for have the same values, and
// that the check names these variables as its inputs (samchon/ttsc#3906).
//
// The cache compared files alone, so a config that turns a rule on under CI
// kept the answer of the first run. A key over the whole environment would
// evaluate a shared config once for each package, whose script a package
// manager describes in the environment (samchon/ttsc#2644).
//
//  1. Digest one environment for questions of every kind, by the rules for
//     names of Windows and of the other systems. Require the authored bytes.
//  2. Store the evaluation of a config that asks each question. Load it in a
//     new process memory after a change, and count the evaluations.
//  3. Require the names it asked for among the inputs of the check, from an
//     evaluation, from a record, without a cache and after a failure.
//
// @evidence contracts/testing.md#behavioral-verification The production loader stores a real record and decides on it under another environment, and the inputs are those that a check publishes.
// @evidence contracts/testing.md#independent-expectations Each digest is the SHA-256 of bytes that are spelled out. test_lint_config_cache_follows_the_variables_a_config_asked_for spells out the same rows for the plugin factory, so neither side can move alone.
// @evidence contracts/testing.md#distinguishing-cases An absent, an empty and a set variable differ. A name that was asked for contrasts with one in a listing, a listing of names with one of values, and a variable of the script with one of the user.
// @evidence contracts/testing.md#execution-ownership The evaluations are supplied functions and no process starts. The variables and the folder of the records belong to the test, and the names it publishes are its own.
func TestConfigCacheFollowsTheVariablesAConfigAskedFor(t *testing.T) {
  const unlisted = "^(?:(?:npm|NPM)_.*|PWD)$"
  names := &configEnvironmentListing{Unlisted: unlisted}
  copied := &configEnvironmentListing{Values: true, Unlisted: unlisted}
  environ := []string{"CI=1", "EMPTY=", "Path=p", "npm_package_name=a", "=C:=C:\\x", "PWD=/a", "Path=late"}
  for _, row := range []struct {
    name     string
    asked    configEnvironment
    environ  []string
    foldCase bool
    bytes    string
  }{
    {"nothing", configEnvironment{}, environ, false, ""},
    {"names", configEnvironment{Reads: []string{"EMPTY", "CI", "ABSENT", "CI"}}, environ, false, "ABSENT\x00\x00CI\x00=1\x00EMPTY\x00=\x00"},
    {"a name of the script", configEnvironment{Reads: []string{"npm_package_name"}}, environ, false, "npm_package_name\x00=a\x00"},
    {"another case", configEnvironment{Reads: []string{"PATH"}}, environ, false, "PATH\x00\x00"},
    {"another case on Windows", configEnvironment{Reads: []string{"path", "Path"}}, environ, true, "PATH\x00=p\x00"},
    {"a listing", configEnvironment{Listing: names}, environ, false, "CI\x00EMPTY\x00Path\x00"},
    {"a copy on Windows", configEnvironment{Listing: copied}, environ, true, "CI\x001\x00EMPTY\x00\x00PATH\x00p\x00"},
    {"a name and a copy", configEnvironment{Reads: []string{"PWD"}, Listing: copied}, []string{"B=2", "PWD=/a", "A=1"}, false, "PWD\x00=/a\x00A\x001\x00B\x002\x00"},
    {"the order of UTF-8", configEnvironment{Reads: []string{"\U00010000", "\uff5e"}}, nil, false, "\uff5e\x00\x00\U00010000\x00\x00"},
    {"a letter without a capital", configEnvironment{Reads: []string{"stra\u00dfe"}}, nil, true, "STRA\u00dfE\x00\x00"},
  } {
    sum := sha256.Sum256([]byte(row.bytes))
    if got := row.asked.digest(row.environ, row.foldCase); got != hex.EncodeToString(sum[:]) {
      t.Errorf("%s: the digest is not that of %q", row.name, row.bytes)
    }
  }

  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  const flag, added = "LINT_CASE_GO_FLAG", "LINT_CASE_GO_ADDED"
  temporary := t.TempDir()
  project := realProjectPath(t.TempDir())
  config := filepath.Join(project, "lint.config.ts")
  evaluations := 0
  inputs := func(text string) []configDependencyFingerprint {
    digest := sha256.Sum256([]byte(text))
    return []configDependencyFingerprint{{
      Path:           config,
      Digest:         hex.EncodeToString(digest[:]),
      IdentityStable: true,
      Kind:           configDependencyFile,
      Realpath:       configDependencyRealpath(config),
      Scope:          configDependencyWatch,
    }}
  }
  load := func(t *testing.T, text string, asked configEnvironment, failure error) {
    t.Helper()
    writeFile(t, config, text)
    // Each load is that of another process, which has the disk alone.
    _, err := loadCachedConfigEvaluation(&configProofs{kept: configEvaluationsIn(temporary)}, config, func(string) (evaluatedConfigFile, error) {
      evaluations++
      if failure != nil {
        return evaluatedConfigFile{environment: asked}, failure
      }
      return evaluatedConfigFile{
        value:             map[string]any{"rules": map[string]any{}},
        dependencyDigests: inputs(text),
        environment:       asked,
      }, nil
    })
    if !errors.Is(err, failure) {
      t.Fatalf("%s: %v", text, err)
    }
  }
  for _, question := range []struct {
    name  string
    asked configEnvironment
    // The evaluations that a second load runs after each change.
    script, value, another int
  }{
    {"nothing", configEnvironment{}, 0, 0, 0},
    {"the variable", configEnvironment{Reads: []string{flag}}, 0, 1, 0},
    {"a variable of the script", configEnvironment{Reads: []string{"npm_package_name"}}, 1, 0, 0},
    {"the names", configEnvironment{Listing: names}, 0, 0, 1},
    {"a copy", configEnvironment{Listing: copied}, 0, 1, 1},
  } {
    for _, change := range []struct {
      name, variable, value string
      want                  int
    }{
      {"no change", flag, "", 0},
      {"another script", "npm_package_name", "second", question.script},
      {"another folder", "PWD", "/second", 0},
      {"another value", flag, "1", question.value},
      {"another variable", added, "1", question.another},
    } {
      t.Run(question.name+", "+change.name, func(t *testing.T) {
        text := "// " + question.name + ", " + change.name + "\n"
        t.Setenv("npm_package_name", "first")
        t.Setenv("PWD", "/first")
        t.Setenv(flag, "")
        evaluations = 0
        load(t, text, question.asked, nil)
        if evaluations != 1 {
          t.Fatalf("the first load ran %d evaluations", evaluations)
        }
        t.Setenv(change.variable, change.value)
        load(t, text, question.asked, nil)
        if got := evaluations - 1; got != change.want {
          t.Errorf("ran %d evaluations, want %d", got, change.want)
        }
      })
    }
  }

  published := func(name string) {
    t.Helper()
    if _, listed := lintEnvironmentInputs()[name]; !listed {
      t.Errorf("%s is no input of the check", name)
    }
  }
  published(flag)
  const stored, uncached, failed = "LINT_CASE_GO_STORED", "LINT_CASE_GO_UNCACHED", "LINT_CASE_GO_FAILED"
  text := "// stored\n"
  writeFile(t, config, text)
  // The descriptor stored this one, so nothing here has published its names.
  configEvaluationsIn(temporary).writeDisk(config, configCacheKey("config-graph", config, []byte(text)), cachedConfigEvaluation{
    Value:               map[string]any{"rules": map[string]any{}},
    Dependencies:        inputs(text),
    DependenciesTracked: true,
    Environment:         configEnvironment{Reads: []string{stored}},
  })
  evaluations = 0
  load(t, text, configEnvironment{}, nil)
  if evaluations != 0 {
    t.Errorf("a stored record ran %d evaluations", evaluations)
  }
  published(stored)
  load(t, "// failed\n", configEnvironment{Reads: []string{failed}}, errors.New("not ready"))
  published(failed)
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "1")
  load(t, "// uncached\n", configEnvironment{Reads: []string{uncached}}, nil)
  published(uncached)
}
