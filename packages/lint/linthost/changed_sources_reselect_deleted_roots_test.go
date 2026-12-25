package linthost

import (
  "path/filepath"
  "sync/atomic"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type rootSelectionDisk struct {
  *driver.OverlayFS
  root    tspath.RootedDirectoryPath
  removed tspath.RootedFilePath
  reads   atomic.Int32
}

func (d *rootSelectionDisk) GetAccessibleEntries(path tspath.RootedDirectoryPath) vfs.Entries {
  if path != d.root {
    return vfs.Entries{}
  }
  names := []string{"a.ts"}
  if d.FileExists(d.removed) {
    names = append(names, "b.ts")
  }
  return vfs.Entries{Files: append(names, "tsconfig.json")}
}

func (d *rootSelectionDisk) DirectoryExists(path tspath.RootedDirectoryPath) bool {
  return path == d.root
}

func (d *rootSelectionDisk) ReadFile(path tspath.RootedFilePath) (string, bool) {
  if path == d.removed {
    d.reads.Add(1)
  }
  return d.OverlayFS.ReadFile(path)
}

// TestChangedSourcesReselectDeletedRoots verifies that a deletion requires
// new root selection before the resident lint Program moves (#3161).
//
//  1. Select two files by wildcard and save one as a readable empty file.
//  2. Edit the first file and remove the second in the same batch.
//  3. Check refusal, the old generation and the roots of a fresh load.
//
// @evidence contracts/testing.md#behavioral-verification The resident batch reads the two inputs and a new config parse selects the remaining root.
// @evidence contracts/testing.md#independent-expectations The memory directory lists a.ts and b.ts until the overlay drops b.ts. Its empty text still denotes an existing file.
// @evidence contracts/testing.md#distinguishing-cases An edit preceding the removal exposes partial application. The old and new file lists must have different lengths.
// @evidence contracts/testing.md#execution-ownership Only private overlay texts and directory entries change. The test closes both in-process Programs.
func TestChangedSourcesReselectDeletedRoots(t *testing.T) {
  root := memoryProjectRoot(t)
  first, second := filepath.Join(root, "a.ts"), filepath.Join(root, "b.ts")
  disk := &rootSelectionDisk{
    OverlayFS: driver.NewOverlayFS(osvfs.FS()),
    root:      tspath.RootedDirectoryPathFromAbsolute(root),
    removed:   tspath.RootedFilePathFromAbsolute(second),
  }
  disk.Set(filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true,"types":[]},"include":["*.ts"]}`)
  disk.Set(first, "export const a = 0;")
  disk.Set(second, "export const b = 0;")
  load := func() *program {
    t.Helper()
    p, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{fs: disk, forceNoEmit: true})
    if err != nil || p == nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %+v", err, diagnostics)
    }
    t.Cleanup(p.close)
    return p
  }
  p := load()
  if len(p.parsed.FileNames()) != 2 || p.sourceFileByPath(second) == nil {
    t.Fatalf("initial selection: %v", p.parsed.FileNames())
  }
  disk.Set(second, "")
  if _, _, ok := p.applyChangedSources([]string{second}, nil); !ok {
    t.Fatal("empty source treated as a deletion")
  }
  if file := p.sourceFileByPath(second); file == nil || file.Text() != "" {
    t.Fatal("empty source was not installed")
  }
  before := p.tsProgram
  disk.Set(first, "export const a = 1;")
  disk.Unset(second)
  disk.reads.Store(0)
  updates, loads, ok := p.applyChangedSources([]string{first, second}, nil)
  if ok || updates != 0 || loads != 0 || p.tsProgram != before {
    t.Errorf("accepted removed wildcard root with updates=%d loads=%d", updates, loads)
  }
  if reads := disk.reads.Load(); reads != 1 {
    t.Errorf("read removed source %d times", reads)
  }
  current := load()
  if len(current.parsed.FileNames()) != 1 || current.sourceFileByPath(first) == nil || current.sourceFileByPath(second) != nil {
    t.Errorf("reselected roots: %v", current.parsed.FileNames())
  }
}
