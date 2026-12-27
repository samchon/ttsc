package driver

import (
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// TestSessionMembershipSharesProbes verifies that a question reads each
// distinct name once and checks an absent package only once.
//
//  1. Load two source files and record an absent package beside them.
//  2. Repeat one candidate as the package appears and disappears.
//  3. Mix a changed source and unknown names in either order.
//
// @evidence contracts/testing.md#behavioral-verification The real session compares current text and a missed package against the same controlled disk.
// @evidence contracts/testing.md#independent-expectations The two authored texts need two reads and the one package requires one probe. A link to their own root changes resolution.
// @evidence contracts/testing.md#distinguishing-cases A byte order mark leaves the answer unchanged. A returning package or a changed member wins even beside an unknown path.
// @evidence contracts/testing.md#execution-ownership One memory project and a session closed by this test supply all reads without a process or watcher.
func TestSessionMembershipSharesProbes(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const content = "export const x = 1;\n"
  one, two := write("src/one.ts", content), write("src/two.ts", "export {};\n")
  session := newIncrementalSession(t, root)
  defer session.Close()
  disk := &sessionMembershipDisk{
    FS:   memoryDisk(root),
    root: shimtspath.RootedDirectoryPathFromAbsolute(root),
    link: shimtspath.RootedDirectoryPathFromAbsolute(root + "/node_modules/missing"),
  }
  session.overlay.FS = compilerFS(disk)
  session.missed = shimcompiler.MissedLookups{Directories: []shimtspath.RootedDirectoryPath{disk.link}}.Members(session.prog.TSProgram, disk)
  write("src/one.ts", "\ufeff"+content)
  for _, linked := range []bool{false, true, false} {
    disk.linked, disk.probes, disk.reads = linked, 0, 0
    if known, same := session.Membership([]string{one, two, one}); !known || same == linked {
      t.Errorf("linked=%v: known=%v same=%v", linked, known, same)
    }
    if disk.probes != 1 || disk.reads != 2 {
      t.Errorf("session membership work: %d probes and %d reads, want 1 and 2", disk.probes, disk.reads)
    }
    if known, same := session.Membership([]string{"relative", one}); known != linked || same {
      t.Errorf("relative and linked=%v: known=%v same=%v", linked, known, same)
    }
  }
  write("src/one.ts", "export const x = 2;\n")
  for _, paths := range [][]string{{"relative", one}, {one, root + "/other.ts"}} {
    if known, same := session.Membership(paths); !known || same {
      t.Errorf("changed beside unknown: known=%v same=%v", known, same)
    }
  }
}

type sessionMembershipDisk struct {
  vfs.FS
  root, link    shimtspath.RootedDirectoryPath
  linked        bool
  probes, reads int
}

func (d *sessionMembershipDisk) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  if path == d.link {
    d.probes++
    return d.linked
  }
  return d.FS.DirectoryExists(path)
}

func (d *sessionMembershipDisk) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  if d.linked && path == d.link.AsPath() {
    return d.root.AsPath()
  }
  return d.FS.Realpath(path)
}

func (d *sessionMembershipDisk) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  d.reads++
  return d.FS.ReadFile(path)
}
