package linthost

import (
  "io/fs"
  "path/filepath"
  "testing"
  "testing/fstest"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type configCandidateDisk struct {
  *driver.OverlayFS
  root   tspath.RootedDirectoryPath
  alias  tspath.RootedFilePath
  target tspath.RootedFilePath
  hidden bool
}

func (d *configCandidateDisk) DirectoryExists(path tspath.RootedDirectoryPath) bool {
  return path == d.root
}

func (d *configCandidateDisk) FileExists(path tspath.RootedFilePath) bool {
  return !(d.hidden && path == d.alias) && d.OverlayFS.FileExists(path)
}

func (d *configCandidateDisk) Realpath(path tspath.RootedPath) tspath.RootedPath {
  if path == d.alias.AsPath() {
    return d.target.AsPath()
  }
  return path
}

func (d *configCandidateDisk) Stat(path tspath.RootedPath) fs.FileInfo {
  if path == d.alias.AsPath() {
    text, _ := d.ReadFile(d.target)
    info, _ := fstest.MapFS{"preset": {Data: []byte(text)}}.Stat("preset")
    return info
  }
  return d.OverlayFS.Stat(path)
}

// TestChangedSourcesRespectMissingConfigCandidates verifies that restoring
// a higher priority base config requires a new lint load (#3396).
//
//  1. Load a fallback config and rebuild the graph with a new JSON import.
//  2. Restore the first candidate and report only its imported target.
//  3. Require refusal before any update and check the options of a new load.
//
// @evidence contracts/testing.md#behavioral-verification The resident lint host handles a source batch and a membership query on the loaded project.
// @evidence contracts/testing.md#independent-expectations The two authored base configs disagree on strict null checks. A fresh parse confirms which base wins.
// @evidence contracts/testing.md#distinguishing-cases The graph alone can change while the base is hidden. Equal JSON text is insufficient once the first choice returns.
// @evidence contracts/testing.md#execution-ownership The Go unit owns the overlay and alias. It opens no editor and starts no command.
func TestChangedSourcesRespectMissingConfigCandidates(t *testing.T) {
  root := memoryProjectRoot(t)
  dir := tspath.RootedDirectoryPathFromAbsolute(root)
  d := &configCandidateDisk{
    OverlayFS: driver.NewOverlayFS(osvfs.FS()),
    root:      dir,
    alias:     dir.ResolveFile("preset"),
    target:    dir.ResolveFile("settings.json"),
    hidden:    true,
  }
  const strict = `{"compilerOptions":{"strictNullChecks":true}}`
  main := filepath.Join(root, "main.ts")
  data := d.target.AsString()
  d.Set(filepath.Join(root, "tsconfig.json"), `{"extends":"./preset","compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true},"files":["main.ts"]}`)
  d.Set(filepath.Join(root, "preset.json"), `{"compilerOptions":{"strictNullChecks":false}}`)
  d.Set(d.alias.AsString(), strict)
  d.Set(data, strict)
  d.Set(main, "export {};")
  load := func() *program {
    t.Helper()
    p, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{fs: d, forceNoEmit: true, recordLookups: true})
    if err != nil || p == nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %+v", err, diagnostics)
    }
    t.Cleanup(p.close)
    return p
  }
  p := load()
  if p.parsed.CompilerOptions().StrictNullChecks.IsTrue() {
    t.Fatal("expected the fallback base")
  }
  d.Set(main, `import "./settings.json";`)
  if _, loads, ok := p.applyChangedSources([]string{main}, nil); !ok || loads != 1 || p.sourceFileByPath(data) == nil {
    t.Fatal("expected the new import to rebuild the graph")
  }
  if updates, loads, ok := p.applyChangedSources([]string{data}, nil); !ok || updates != 1 || loads != 0 {
    t.Fatal("the hidden candidate invalidated the graph")
  }
  d.hidden = false
  state := residentCheckState{program: p}
  if state.membershipAnswer([]string{data}) != membershipMoved {
    t.Error("membership missed the restored config")
  }
  generation := p.tsProgram
  if updates, loads, ok := p.applyChangedSources([]string{data}, nil); ok || updates != 0 || loads != 0 || p.tsProgram != generation {
    t.Error("lint accepted the restored config candidate")
  }
  if !load().parsed.CompilerOptions().StrictNullChecks.IsTrue() {
    t.Fatal("fresh load retained the fallback base")
  }
}
