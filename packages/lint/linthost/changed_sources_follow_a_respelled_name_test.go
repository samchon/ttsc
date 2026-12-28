package linthost

import (
  "io/fs"
  "path/filepath"
  "slices"
  "strings"
  "testing"
  "testing/fstest"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestChangedSourcesFollowARespelledName verifies that a source renamed in
// letter case alone makes a resident Program load again (samchon/ttsc#3689).
//
// Where the filesystem ignores the letter case, the old name still finds the
// file with the same text, so the change passed for a save that moved nothing.
// Rules about file names, config patterns and messages then kept the old name.
// A Program can also hold a source under the name an import gives it, which no
// load would change, so another name alone is no reason to load again. Windows
// resolves a path to its stored name and macOS repeats the asked one, so a
// Program has to notice the rename on both.
//
//  1. Load a project on a disk that ignores the letter case, with and without
//     the record of its lookups, and report every source unchanged.
//  2. Rename a selected file, and a folder of one, and report the old or the new
//     name. Require another load.
//  3. Report sources under the name of their import, of the "files" list and of
//     a project folder in the caller's letter case. Require the Program to stay.
//     Only the record can say so of a source that the config did not select.
//
// @evidence contracts/testing.md#behavioral-verification The update that every resident host runs decides over a real Program and the live disk.
// @evidence contracts/testing.md#independent-expectations The authored directory listing holds the stored names, and tsconfig's file selection reads them.
// @evidence contracts/testing.md#distinguishing-cases A renamed leaf differs from a renamed folder, and either report from the other. Four names that differ from the disk before and after a load separate from both.
// @evidence contracts/testing.md#execution-ownership A private memory disk supplies the names and the case policy on every system, and nothing is written.
func TestChangedSourcesFollowARespelledName(t *testing.T) {
  root := memoryProjectRoot(t)
  const text = "export const value = 1;\n"
  for _, row := range []struct {
    name, config string
    files        []string
    // from and to are the stored names of a renamed source.
    from, to string
    // cwd spells the project folder otherwise than the disk.
    cwd string
    // unselected is a source that only an import reaches.
    unselected string
  }{
    {name: "a saved file", config: `"include":["src"]`, files: []string{"src/group/item.ts"}},
    {name: "a renamed file", config: `"include":["src"]`, files: []string{"src/group/item.ts"}, from: "src/group/item.ts", to: "src/group/Item.ts"},
    {name: "a renamed folder", config: `"include":["src"]`, files: []string{"src/group/item.ts"}, from: "src/group/item.ts", to: "src/Group/item.ts"},
    {name: "a name from a list", config: `"files":["src/Item.ts"]`, files: []string{"src/item.ts"}},
    {name: "a name from an import", config: `"include":["src"]`, files: []string{"src/a.ts", "src/item.ts"}},
    {name: "a name from an import alone", config: `"files":["src/a.ts"]`, files: []string{"src/a.ts", "src/item.ts"}, unselected: "src/item.ts"},
    {name: "a renamed file under the name of its import", config: `"include":["src"]`, files: []string{"src/a.ts", "src/item.ts"}, from: "src/item.ts", to: "src/Item.ts"},
    {name: "a folder in another letter case", config: `"include":["src"]`, files: []string{"src/item.ts"}, cwd: strings.ToUpper(root)},
  } {
    for variant := range 8 {
      recorded, renamed, resolves := variant&1 != 0, variant&2 != 0, variant&4 != 0
      if renamed && row.to == "" {
        continue
      }
      disk := &respellingDisk{FS: osvfs.FS(), files: map[string]string{}, resolves: resolves}
      at := func(name string) string { return filepath.ToSlash(root) + "/" + name }
      disk.files[at("tsconfig.json")] = `{"compilerOptions":{"types":[],"noLib":true,"forceConsistentCasingInFileNames":false},` + row.config + `}`
      for _, name := range row.files {
        disk.files[at(name)] = text
      }
      if _, imports := disk.files[at("src/a.ts")]; imports {
        disk.files[at("src/a.ts")] = "export { value } from \"./Item\";\n"
      }
      cwd := root
      if row.cwd != "" {
        cwd = row.cwd
      }
      p, diagnostics, err := loadFixtureProgram(t, cwd, loadProgramOptions{fs: disk, forceNoEmit: true, recordLookups: recorded})
      if err != nil || len(diagnostics) != 0 {
        t.Fatalf("%s: %v %+v", row.name, err, diagnostics)
      }
      reports := row.files
      if renamed {
        delete(disk.files, at(row.from))
        disk.files[at(row.to)] = text
        reports = []string{row.from, row.to}
      }
      for _, report := range reports {
        _, loads, kept := p.applyChangedSources([]string{filepath.Join(cwd, filepath.FromSlash(report))}, nil)
        want := !renamed && (recorded || report != row.unselected)
        if kept != want || loads != 0 {
          t.Errorf("%s, reported as %s with recorded=%t and resolves=%t: the Program was kept=%t after %d loads", row.name, report, recorded, resolves, kept, loads)
        }
      }
      p.close()
    }
  }
}

// respellingDisk holds text files in memory and ignores the letter case of
// their names, as Windows and macOS do.
type respellingDisk struct {
  vfs.FS
  files map[string]string
  // resolves is whether Realpath corrects the letter case.
  resolves bool
}

func (d *respellingDisk) CaseSensitivity() shimtspath.CaseSensitivity {
  return shimtspath.CaseInsensitive
}

func (d *respellingDisk) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  for file, text := range d.files {
    if strings.EqualFold(file, string(path)) {
      return text, true
    }
  }
  return "", false
}

func (d *respellingDisk) FileExists(path shimtspath.RootedFilePath) bool {
  _, ok := d.ReadFile(path)
  return ok
}

func (d *respellingDisk) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  entries := d.GetAccessibleEntries(path)
  return len(entries.Files)+len(entries.Directories) != 0
}

func (d *respellingDisk) GetAccessibleEntries(path shimtspath.RootedDirectoryPath) vfs.Entries {
  prefix := strings.TrimSuffix(string(path), "/") + "/"
  var entries vfs.Entries
  for file := range d.files {
    if len(file) <= len(prefix) || !strings.EqualFold(file[:len(prefix)], prefix) {
      continue
    }
    if directory, _, nested := strings.Cut(file[len(prefix):], "/"); !nested {
      entries.Files = append(entries.Files, directory)
    } else if !slices.Contains(entries.Directories, directory) {
      entries.Directories = append(entries.Directories, directory)
    }
  }
  slices.Sort(entries.Files)
  slices.Sort(entries.Directories)
  return entries
}

// Stat says what a name leads to, which the index of missed lookups asks.
func (d *respellingDisk) Stat(path shimtspath.RootedPath) vfs.FileInfo {
  entry := &fstest.MapFile{Mode: fs.ModeDir}
  if text, ok := d.ReadFile(shimtspath.RootedFilePathFromPath(path)); ok {
    entry = &fstest.MapFile{Data: []byte(text)}
  } else if !d.DirectoryExists(shimtspath.RootedDirectoryPathFromPath(path)) {
    return nil
  }
  info, err := fstest.MapFS{"entry": entry}.Stat("entry")
  if err != nil {
    return nil
  }
  return info
}

// Realpath answers with the stored name as Windows does, or repeats the asked
// name as macOS does where no link is involved.
func (d *respellingDisk) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  for file := range d.files {
    if d.resolves && len(file) >= len(path) && strings.EqualFold(file[:len(path)], string(path)) {
      return shimtspath.RootedPath(file[:len(path)])
    }
  }
  return path
}
