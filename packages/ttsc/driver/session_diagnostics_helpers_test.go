package driver

import (
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"

  _ "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// memoryConfig is the project of a test that asks how a session reuses results.
// The default libraries hold most of a small Program's declarations, so
// checking them again for every generation and every cold load is nearly all
// such a test would do.
const memoryConfig = `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`

// memoryFS is a disk of text files held in memory. Directories exist while a
// file lies below them. The embedded nil filesystem stops a test whose compiler
// asks for an operation this disk does not model.
type memoryFS struct {
  vfs.FS
  mu    sync.RWMutex
  files map[string]string
  // folds makes names equal in any letter case, as Windows and macOS have it.
  folds bool
  // cold shares parsed files among this project's cold loads only, so no cold
  // answer comes from a file a session parsed.
  cold *shimcompiler.ParsedFileCache
}

// memoryProjects finds the disk of a root newMemoryProject returned.
var memoryProjects sync.Map

// newMemoryProject returns the root of an empty project on its own memoryFS.
func newMemoryProject(t *testing.T) string {
  t.Helper()
  root := shimtspath.NormalizePath(t.TempDir())
  memoryProjects.Store(root, &memoryFS{files: map[string]string{}, cold: shimcompiler.NewParsedFileCache()})
  t.Cleanup(func() { memoryProjects.Delete(root) })
  return root
}

func memoryDisk(root string) *memoryFS {
  disk, _ := memoryProjects.Load(root)
  found, _ := disk.(*memoryFS)
  return found
}

// residentDisk returns a compiler filesystem over root's disk with a new
// metadata cache, as DefaultFS is one over the operating system's.
func residentDisk(root string) vfs.FS {
  if disk := memoryDisk(root); disk != nil {
    return compilerFS(disk)
  }
  return DefaultFS()
}

func (d *memoryFS) CaseSensitivity() shimtspath.CaseSensitivity {
  if d.folds {
    return shimtspath.CaseInsensitive
  }
  return shimtspath.CaseSensitive
}

func (d *memoryFS) FileExists(path shimtspath.RootedFilePath) bool {
  _, ok := d.ReadFile(path)
  return ok
}

func (d *memoryFS) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  d.mu.RLock()
  defer d.mu.RUnlock()
  text, ok := d.files[string(path)]
  if !ok && d.folds {
    for file, text := range d.files {
      if strings.EqualFold(file, string(path)) {
        return text, true
      }
    }
  }
  return text, ok
}

func (d *memoryFS) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  entries := d.GetAccessibleEntries(path)
  return len(entries.Files)+len(entries.Directories) != 0
}

// The missed lookup index asks whether a spelling still names a file
// before it resolves a possible link (#3373). This disk has no clock.
func (d *memoryFS) Stat(path shimtspath.RootedPath) vfs.FileInfo {
  if text, ok := d.ReadFile(shimtspath.RootedFilePathFromPath(path)); ok {
    return &compilationSnapshotInfo{Filename: shimtspath.GetBaseFileName(string(path)), Length: int64(len(text)), Bits: 0o644}
  }
  if d.DirectoryExists(shimtspath.RootedDirectoryPathFromPath(path)) {
    return &compilationSnapshotInfo{Filename: shimtspath.GetBaseFileName(string(path)), Bits: os.ModeDir | 0o755}
  }
  return nil
}

func (d *memoryFS) GetAccessibleEntries(path shimtspath.RootedDirectoryPath) vfs.Entries {
  d.mu.RLock()
  defer d.mu.RUnlock()
  prefix := strings.TrimSuffix(string(path), "/") + "/"
  var entries vfs.Entries
  for file := range d.files {
    below, inside := strings.CutPrefix(file, prefix)
    if !inside {
      continue
    }
    if directory, _, nested := strings.Cut(below, "/"); !nested {
      entries.Files = append(entries.Files, below)
    } else if !slices.Contains(entries.Directories, directory) {
      entries.Directories = append(entries.Directories, directory)
    }
  }
  slices.Sort(entries.Files)
  slices.Sort(entries.Directories)
  return entries
}

func (d *memoryFS) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath { return path }

func (d *memoryFS) write(file, text string) {
  d.mu.Lock()
  defer d.mu.Unlock()
  d.files[file] = text
}

func (d *memoryFS) remove(file string) {
  d.mu.Lock()
  defer d.mu.Unlock()
  delete(d.files, file)
}

// residentFixtureWriter writes files below root, on its memoryFS if it has one.
func residentFixtureWriter(t *testing.T, root string) func(name, text string) string {
  return func(name, text string) string {
    t.Helper()
    if disk := memoryDisk(root); disk != nil {
      file := shimtspath.ResolvePath(root, filepath.ToSlash(name))
      disk.write(file, text)
      return file
    }
    file := filepath.Join(root, name)
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
}

func newIncrementalSession(t *testing.T, root string) *Session {
  t.Helper()
  return openResidentSession(t, root, LoadProgramOptions{ForceNoEmit: true, IncrementalDiagnostics: true})
}

// openResidentSession loads root as a resident host does.
func openResidentSession(t *testing.T, root string, options LoadProgramOptions) *Session {
  t.Helper()
  overlay := NewOverlayFS(residentDisk(root))
  options.FS = overlay
  program, diags, err := LoadProgram(root, "tsconfig.json", options)
  if err != nil || program == nil {
    t.Fatalf("resident load: %v %v", err, diags)
  }
  return NewSessionFromProgram(root, overlay, program)
}

func containsCode(diagnostics []Diagnostic, code int32) bool {
  for _, diagnostic := range diagnostics {
    if diagnostic.Code == code {
      return true
    }
  }
  return false
}

// assertMatchesCold requires resident, program's report for this
// generation, to equal a cold load's, including each raw diagnostic's related
// locations, and requires every location to name program's current
// SourceFile.
func assertMatchesCold(t *testing.T, root, label string, program *Program, resident []Diagnostic) {
  t.Helper()
  if difference := differenceFromCold(t, root, program, resident); difference != "" {
    t.Fatalf("%s: %s", label, difference)
  }
}

// differenceFromCold describes the first difference, or returns "".
func differenceFromCold(t *testing.T, root string, program *Program, resident []Diagnostic) string {
  t.Helper()
  options := LoadProgramOptions{ForceNoEmit: true, FS: residentDisk(root)}
  if disk := memoryDisk(root); disk != nil {
    options.ParsedFiles = disk.cold
  }
  cold, diags, err := LoadProgram(root, "tsconfig.json", options)
  if err != nil || cold == nil {
    t.Fatalf("cold load: %v %v", err, diags)
  }
  defer cold.Close()
  expected := cold.Diagnostics()
  if len(expected) != len(resident) {
    return fmt.Sprintf("resident %d diagnostics, cold %d\nresident=%v\ncold=%v", len(resident), len(expected), resident, expected)
  }
  for index := range expected {
    want, got := expected[index], resident[index]
    if want.File != got.File || want.Line != got.Line || want.Column != got.Column || want.Code != got.Code || want.Message != got.Message {
      return fmt.Sprintf("diagnostic %d = %+v, cold %+v", index, got, want)
    }
    if (want.raw == nil) != (got.raw == nil) {
      return fmt.Sprintf("diagnostic %d raw presence differs", index)
    }
    if want.raw != nil {
      if file := got.raw.File(); !isCurrentFile(program, file) {
        return fmt.Sprintf("diagnostic %d %q names a previous generation's %s", index, got.Message, file.FileName())
      }
      if difference := relatedDifference(program, want.raw.RelatedInformation(), got.raw.RelatedInformation()); difference != "" {
        return fmt.Sprintf("diagnostic %d %q: %s", index, got.Message, difference)
      }
    }
  }
  return ""
}

// isCurrentFile reports whether a location without a file, in program or in its
// config names what program holds now.
func isCurrentFile(program *Program, file *ast.SourceFile) bool {
  if file == nil || program.TSProgram.GetSourceFile(file.FileName()) == file {
    return true
  }
  config := program.ParsedConfig.ConfigFile
  return config != nil && config.SourceFile == file
}

func relatedDifference(program *Program, want, got []*ast.Diagnostic) string {
  if len(want) != len(got) {
    return fmt.Sprintf("%d related locations, cold %d", len(got), len(want))
  }
  for index := range want {
    if want[index].Pos() != got[index].Pos() || want[index].Len() != got[index].Len() {
      return fmt.Sprintf("related location %d at %d+%d, cold %d+%d", index, got[index].Pos(), got[index].Len(), want[index].Pos(), want[index].Len())
    }
    if file := got[index].File(); !isCurrentFile(program, file) {
      return fmt.Sprintf("related location %d names a previous generation's %s", index, file.FileName())
    }
    if difference := relatedDifference(program, want[index].RelatedInformation(), got[index].RelatedInformation()); difference != "" {
      return difference
    }
  }
  return ""
}
