package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
  "time"
)

// TestConfigCacheKeepsNoRecordItCannotOwn verifies that the disk cache of
// configs writes and reads only a private folder, and that a cache that cannot
// answer costs an evaluation and nothing else.
//
// The folder lies in a shared temporary directory. A file or a link under its
// name belongs to somebody else, and a record written through it lands in their
// directory. A lint run must not fail over a cache either.
//
//  1. Select the folder below a directory where its name is free, a file, a
//     directory and a link, and for a relative config without a directory.
//  2. Store records that cannot be encoded, named, moved or placed, and read
//     each back.
//  3. Turn the cache off, and load a config twice.
//  4. Load a config that does not exist, and take the digest of absent inputs.
//
// @evidence contracts/testing.md#behavioral-verification configCacheDirAmong, readDisk, writeDisk, loadCachedConfigEvaluation and configDependencyDigest are called on an owned directory, and their answers and every file they leave are compared.
// @evidence contracts/testing.md#independent-expectations Only a real directory of that name is private. A refused write leaves the listing the test authored, and the digest of an absent optional file is the SHA-256 of the encoding the loader in Node shares.
// @evidence contracts/testing.md#distinguishing-cases An existing directory and a free name are taken, while a file and a link are not. A record without a folder reports that no write was tried, and every other failure that one was.
// @evidence contracts/testing.md#execution-ownership The test owns the config memory, its temporary folders and the variable that turns the cache off. A Windows account without the privilege for a symbolic link gets a junction. No process starts.
func TestConfigCacheKeepsNoRecordItCannotOwn(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  const folder = "ttsc-lint-config-cache"
  root := realProjectPath(t.TempDir())
  project := filepath.Join(root, "project")
  config := filepath.Join(project, "lint.config.js")
  writeFile(t, config, "module.exports = {};\n")
  parent := func(name string) string {
    directory := filepath.Join(root, name)
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
    return directory
  }
  free, file, kept, link := parent("free"), parent("file"), parent("kept"), parent("link")
  writeFile(t, filepath.Join(file, folder), "somebody else's\n")
  parent(filepath.Join("kept", folder))
  linkDirectory(t, parent("elsewhere"), filepath.Join(link, folder))
  for _, selection := range []struct{ name, location, candidate, want string }{
    {"a free name", config, free, filepath.Join(free, folder)},
    {"a directory", config, kept, filepath.Join(kept, folder)},
    {"a file", config, file, ""},
    {"a link", config, link, ""},
    {"a relative config without a directory", "lint.config.js", "relative", ""},
  } {
    if got := configCacheDirAmong(selection.location, root, []string{selection.candidate}); got != selection.want {
      t.Errorf("%s selects %q, want %q", selection.name, got, selection.want)
    }
  }

  value := map[string]any{"rules": map[string]any{"no-var": "error"}}
  below := func(directories ...string) *configEvaluations {
    asked := 0
    return newConfigEvaluations(func() []string {
      directory := directories[min(asked, len(directories)-1)]
      asked++
      return []string{directory}
    }, nil)
  }
  blocked := parent(filepath.Join("blocked", folder, "key.json"))
  writeFile(t, filepath.Join(blocked, "inside"), "")
  for _, record := range []struct {
    name      string
    kept      *configEvaluations
    key       string
    value     any
    attempted bool
    // left is the listing of the folder below the first directory.
    directory string
    left      string
  }{
    {"no folder", below(file), "key", value, false, file, ""},
    {"a value no JSON has", below(parent("unencodable")), "key", func() {}, false, "", ""},
    {"a folder that moves", below(parent("before"), parent("after")), "key", value, true, filepath.Join(root, "after"), ""},
    {"a name with a separator", below(kept), "nested/key", value, true, filepath.Join(kept, folder), ""},
    {"a directory under the name of the record", below(filepath.Join(root, "blocked")), "key", value, true, filepath.Join(root, "blocked", folder), "key.json"},
  } {
    if attempted := record.kept.writeDisk(config, record.key, cachedConfigEvaluation{Value: record.value}); attempted != record.attempted {
      t.Errorf("%s: a write was tried: %t", record.name, attempted)
    }
    if cached, hit := record.kept.readDisk(config, record.key); hit {
      t.Errorf("%s: the record %v is read back", record.name, cached.Value)
    }
    if record.directory == "" || record.directory == file {
      continue
    }
    entries, err := os.ReadDir(record.directory)
    names := make([]string, 0, len(entries))
    for _, entry := range entries {
      names = append(names, entry.Name())
    }
    if err != nil || strings.Join(names, " ") != record.left {
      t.Errorf("%s: the folder holds %v (%v), want %q", record.name, names, err, record.left)
    }
  }
  assertFileText(t, filepath.Join(file, folder), "somebody else's\n")

  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "1")
  memory := configEvaluationsIn(free)
  calls := 0
  evaluate := func(string) (any, error) {
    calls++
    return map[string]any{"generation": float64(calls)}, nil
  }
  for want := 1; want <= 2; want++ {
    if loaded, err := loadCachedConfigValue(memory, config, evaluate); err != nil || configCacheGeneration(loaded) != float64(want) {
      t.Errorf("load %d without a cache: %v, %v", want, loaded, err)
    }
  }
  if len(memory.entries) != 0 {
    t.Errorf("a cache that is off holds %d evaluations", len(memory.entries))
  }
  if hashRuleConfigs(configStateResolver{RuleResolver: RuleConfig{}, dependencies: []configDependencyFingerprint{{Path: config}}}, nil, time.Now()) != nil {
    t.Error("a cache that is off records the state of a config")
  }
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  absent := filepath.Join(project, "absent.config.js")
  if _, err := loadCachedConfigValue(memory, absent, evaluate); !errors.Is(err, os.ErrNotExist) || !strings.HasPrefix(err.Error(), "@ttsc/lint: read config file "+absent+": ") || calls != 2 {
    t.Errorf("an absent config: %v after %d evaluations", err, calls)
  }
  missing := sha256.Sum256([]byte("missing\x00"))
  if digest, err := configDependencyDigest(configDependencyFingerprint{Path: absent, Kind: configDependencyOptionalFile}); err != nil || digest != hex.EncodeToString(missing[:]) {
    t.Errorf("an absent optional input has the digest %q (%v)", digest, err)
  }
  if digest, err := configDependencyDigest(configDependencyFingerprint{Path: absent, Kind: configDependencyFile}); digest != "" || !errors.Is(err, os.ErrNotExist) {
    t.Errorf("an absent input has the digest %q (%v)", digest, err)
  }
  files, directories, entries := configWatchInputs([]configDependencyFingerprint{
    {Path: absent, Kind: configDependencyFile, Scope: configDependencyCache},
    {Path: config, Kind: configDependencyFile, Scope: configDependencyWatch},
  })
  if len(files) != 1 || files[0] != config || len(directories) != 0 || len(entries) != 0 {
    t.Errorf("a watcher observes %v, %v and %v", files, directories, entries)
  }
}
