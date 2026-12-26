package linthost

import (
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// TestMembershipSharesPackageProbes verifies that lint asks about a missing
// package once per question, even for repeated members.
//
//  1. Hold two source files and give the Program an absent package lookup.
//  2. Count source reads and package probes while the package is absent,
//     leads to the project and is absent again.
//  3. Place an unknown candidate on each side of a recovered link.
//
// @evidence contracts/testing.md#behavioral-verification The lint membership query consults the real missed member index and a disk counting both kinds of access.
// @evidence contracts/testing.md#independent-expectations Two distinct sources require two reads. One absent package needs one probe and only a link to the project changes the answer.
// @evidence contracts/testing.md#distinguishing-cases The same question sees both transitions and repeats one member. A relative candidate stops later observations without erasing an earlier change.
// @evidence contracts/testing.md#execution-ownership A single in-process Program uses a private project and an injected filesystem. The test starts no watcher or host.
func TestMembershipSharesPackageProbes(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  one, two := filepath.Join(root, "one.ts"), filepath.Join(root, "two.ts")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"types":[],"noLib":true},"files":["one.ts","two.ts"]}`)
  writeFile(t, one, "export const one = 1;")
  writeFile(t, two, "export const two = 2;")
  p, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true, recordLookups: true})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %+v", err, diagnostics)
  }
  t.Cleanup(p.close)
  disk := &membershipProbeDisk{
    FS:   p.sourceDisk(),
    root: shimtspath.RootedDirectoryPathFromAbsolute(root),
    link: shimtspath.RootedDirectoryPathFromAbsolute(filepath.Join(root, "node_modules", "missing")),
  }
  p.sourceFS = disk
  p.missed = shimcompiler.MissedLookups{Directories: []shimtspath.RootedDirectoryPath{disk.link}}.Members(p.tsProgram, disk)
  state := residentCheckState{program: p}
  for _, linked := range []bool{false, true, false} {
    disk.linked, disk.probes, disk.reads = linked, 0, 0
    want := membershipSame
    if linked {
      want = membershipMoved
    }
    if got := state.membershipAnswer([]string{one, two, one}); got != want {
      t.Errorf("linked=%v: got %s, want %s", linked, got, want)
    }
    if disk.probes != 1 || disk.reads != 2 {
      t.Errorf("lint membership work: %d probes and %d reads, want 1 and 2", disk.probes, disk.reads)
    }
    if !linked {
      want = membershipUnknown
    }
    if got := state.membershipAnswer([]string{one, "relative"}); got != want {
      t.Errorf("relative last, linked=%v: %s", linked, got)
    }
    if got := state.membershipAnswer([]string{"relative", one}); got != membershipUnknown {
      t.Errorf("relative first: %s", got)
    }
  }
}

type membershipProbeDisk struct {
  vfs.FS
  root, link    shimtspath.RootedDirectoryPath
  linked        bool
  probes, reads int
}

func (d *membershipProbeDisk) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  if path == d.link {
    d.probes++
    return d.linked
  }
  return d.FS.DirectoryExists(path)
}

func (d *membershipProbeDisk) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  if d.linked && path == d.link.AsPath() {
    return d.root.AsPath()
  }
  return d.FS.Realpath(path)
}

func (d *membershipProbeDisk) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  if strings.HasSuffix(string(path), ".ts") {
    d.reads++
  }
  return d.FS.ReadFile(path)
}
