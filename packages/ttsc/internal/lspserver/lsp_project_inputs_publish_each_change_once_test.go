package lspserver

import (
  "encoding/json"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestProjectInputsPublishEachChangeOnce verifies when a plugin's answer about
// its project inputs replaces the published one, and when the editor's watcher
// registration hears of it.
//
// A change that is taken for the old answer leaves a file unwatched. An equal
// answer taken for a change registers every watcher again on each save.
//
//  1. Compare one answer with a copy of it and with one change of each field.
//  2. Let a plugin answer, repeat itself and change its answer, and count the
//     observer's calls.
//  3. Store an answer of an older refresh after a newer one, and require the
//     newer one to stand.
//  4. Change a reload file and refresh, and require the baseline that the
//     session started with, so the change is still seen.
//
// @evidence contracts/testing.md#behavioral-verification The real comparison, discovery, store and currentness check run on answers of the plugin protocol.
// @evidence contracts/testing.md#independent-expectations Each row changes one authored field, so its verdict is known without the comparison.
// @evidence contracts/testing.md#distinguishing-cases Every compared field has a row that changes a value and, for a list, one that adds an entry.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; the plugin process is the source's own supplied value and no process starts.
func TestProjectInputsPublishEachChangeOnce(t *testing.T) {
  root := filepath.ToSlash(pathidentity.Real(t.TempDir()))
  file, other := root+"/a.json", root+"/b.json"
  key := pathidentity.Key(file)
  base := func() LSPProjectInputSnapshot {
    return LSPProjectInputSnapshot{
      Root:                   root,
      Files:                  []string{file},
      Globs:                  []string{root + "/*.md"},
      ReloadFiles:            []string{file},
      ReloadDirectories:      []string{file},
      ReloadDirectoryEntries: map[string][]string{key: {"entry"}},
      ReloadFileDigests:      map[string]string{key: "digest"},
      ReloadDirectoryDigests: map[string]string{key: "digest"},
    }
  }
  if !projectInputSnapshotsEqual(base(), base()) {
    t.Fatal("equal answers differ")
  }
  for name, change := range map[string]func(*LSPProjectInputSnapshot){
    "root":                      func(s *LSPProjectInputSnapshot) { s.Root += "/nested" },
    "file":                      func(s *LSPProjectInputSnapshot) { s.Files[0] = other },
    "another file":              func(s *LSPProjectInputSnapshot) { s.Files = append(s.Files, other) },
    "glob":                      func(s *LSPProjectInputSnapshot) { s.Globs[0] = root + "/*.txt" },
    "another glob":              func(s *LSPProjectInputSnapshot) { s.Globs = append(s.Globs, other) },
    "reload file":               func(s *LSPProjectInputSnapshot) { s.ReloadFiles[0] = other },
    "another reload file":       func(s *LSPProjectInputSnapshot) { s.ReloadFiles = append(s.ReloadFiles, other) },
    "reload file digest":        func(s *LSPProjectInputSnapshot) { s.ReloadFileDigests[key] = "changed" },
    "reload directory":          func(s *LSPProjectInputSnapshot) { s.ReloadDirectories[0] = other },
    "another reload directory":  func(s *LSPProjectInputSnapshot) { s.ReloadDirectories = append(s.ReloadDirectories, other) },
    "reload directory digest":   func(s *LSPProjectInputSnapshot) { s.ReloadDirectoryDigests[key] = "changed" },
    "reload directory entry":    func(s *LSPProjectInputSnapshot) { s.ReloadDirectoryEntries[key][0] = "changed" },
    "every reload entry counts": func(s *LSPProjectInputSnapshot) { s.ReloadDirectoryEntries = nil },
  } {
    changed := base()
    change(&changed)
    if projectInputSnapshotsEqual(base(), changed) || projectInputSnapshotsEqual(changed, base()) {
      t.Errorf("a changed %s was taken for the old answer", name)
    }
  }

  hosts, source := newAuthoredResidents(t)
  source.cwd = root
  plugin := NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: "/cache/plugin", ProjectInputs: true}
  source.plugins = []NativeLSPPluginEntry{plugin}
  answer := LSPProjectInputSnapshot{Root: root, Files: []string{file}, ReloadFiles: []string{other}}
  hosts.answer = func(string) (string, bool) {
    body, err := json.Marshal(answer)
    if err != nil {
      t.Error(err)
    }
    return `{"result":` + string(body) + `,"code":0}` + "\n", false
  }
  observed := 0
  source.SetProjectInputsObserver(func() { observed++ })
  discover := func(generation uint64, want int, files ...string) {
    t.Helper()
    source.discoverProjectInputs(generation)
    if got := source.ProjectInputs().Files; observed != want || len(got) != len(files) {
      t.Fatalf("answer %d was observed %d times in all, want %d, and publishes %q, want %q", generation, observed, want, got, files)
    }
  }
  discover(1, 1, file)
  discover(2, 1, file)
  answer.Files = append(answer.Files, other)
  discover(4, 2, file, other)
  answer.Files = nil
  discover(3, 2, file, other)

  if !source.ProjectInputReloadFingerprintsAreCurrent() {
    t.Fatal("an unchanged reload file is not current")
  }
  if err := os.WriteFile(filepath.FromSlash(other), []byte("{}"), 0o644); err != nil {
    t.Fatal(err)
  }
  answer.Files = []string{file}
  discover(5, 3, file)
  if source.ProjectInputReloadFingerprintsAreCurrent() {
    t.Fatal("a refresh accepted the changed reload file as the session's baseline")
  }
}
